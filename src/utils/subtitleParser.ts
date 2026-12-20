import type { SubtitlePhrase, SubtitleWord } from "../components/AiSubtitleModal";

export interface RawSubtitleCue {
  start: number;
  end: number;
  text: string;
}

function parseTimestampToSeconds(raw: string): number | null {
  const cleaned = raw.trim().replace(",", ".");
  const parts = cleaned.split(":");
  if (parts.length === 3) {
    const h = parseFloat(parts[0]);
    const m = parseFloat(parts[1]);
    const s = parseFloat(parts[2]);
    if (isNaN(h) || isNaN(m) || isNaN(s)) return null;
    return h * 3600 + m * 60 + s;
  }
  if (parts.length === 2) {
    const m = parseFloat(parts[0]);
    const s = parseFloat(parts[1]);
    if (isNaN(m) || isNaN(s)) return null;
    return m * 60 + s;
  }
  return null;
}

function stripSubtitleMarkup(text: string): string {
  return text
    .replace(/\{\\[^}]*\}/g, "") // ASS override tags like {\an8}
    .replace(/<[^>]+>/g, "") // HTML/VTT tags like <i>, <b>, <c.color>
    .replace(/\\N/g, " ")
    .replace(/\\n/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseSubtitleContent(content: string, fileName = ""): RawSubtitleCue[] {
  const normalized = content.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lowerName = fileName.toLowerCase();

  const isAss =
    lowerName.endsWith(".ass") ||
    lowerName.endsWith(".ssa") ||
    (normalized.includes("[Script Info]") && normalized.includes("Dialogue:"));

  if (isAss) {
    return parseAssContent(normalized);
  }

  return parseSrtOrVttContent(normalized);
}

function parseAssContent(content: string): RawSubtitleCue[] {
  const cues: RawSubtitleCue[] = [];
  let textFieldIdx = 9; // Default ASS Dialogue format has Text at column index 9

  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith("Format:")) {
      const cols = line
        .slice("Format:".length)
        .split(",")
        .map((c) => c.trim().toLowerCase());
      const idx = cols.indexOf("text");
      if (idx >= 0) textFieldIdx = idx;
      continue;
    }

    if (!line.startsWith("Dialogue:")) continue;
    const body = line.slice("Dialogue:".length).trimStart();
    const parts = body.split(",");
    if (parts.length <= textFieldIdx) continue;

    const start = parseTimestampToSeconds(parts[1]);
    const end = parseTimestampToSeconds(parts[2]);
    if (start === null || end === null || end <= start) continue;

    const rawText = parts.slice(textFieldIdx).join(",");
    const text = stripSubtitleMarkup(rawText);
    if (!text) continue;

    cues.push({ start, end, text });
  }

  return cues.sort((a, b) => a.start - b.start);
}

function parseSrtOrVttContent(content: string): RawSubtitleCue[] {
  const cues: RawSubtitleCue[] = [];
  const blocks = content.split(/\n{2,}/);

  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;

    const firstUpper = lines[0].toUpperCase();
    if (firstUpper.startsWith("WEBVTT") || firstUpper.startsWith("NOTE") || firstUpper.startsWith("STYLE")) {
      continue;
    }

    const timeLineIdx = lines.findIndex((l) => l.includes("-->"));
    if (timeLineIdx === -1) continue;

    const timeLine = lines[timeLineIdx];
    const arrowParts = timeLine.split("-->");
    if (arrowParts.length < 2) continue;

    const start = parseTimestampToSeconds(arrowParts[0]);
    const endToken = arrowParts[1].trim().split(/\s+/)[0];
    const end = parseTimestampToSeconds(endToken);
    if (start === null || end === null || end <= start) continue;

    const textLines = lines.slice(timeLineIdx + 1);
    const text = stripSubtitleMarkup(textLines.join(" "));
    if (!text) continue;

    cues.push({ start, end, text });
  }

  return cues.sort((a, b) => a.start - b.start);
}

function distributeWordsTiming(words: string[], start: number, end: number): SubtitleWord[] {
  if (words.length === 0) return [];
  const duration = Math.max(0.15, end - start);
  const weights = words.map((w) => Math.max(1, w.replace(/[^\p{L}\p{N}]/gu, "").length || w.length));
  const totalWeight = weights.reduce((acc, w) => acc + w, 0) || words.length;

  let cursor = start;
  return words.map((word, idx) => {
    const share = (weights[idx] / totalWeight) * duration;
    const wStart = Number(cursor.toFixed(3));
    const wEnd = idx === words.length - 1 ? Number(end.toFixed(3)) : Number((cursor + share).toFixed(3));
    cursor += share;
    return {
      word,
      start: wStart,
      end: Math.max(wStart + 0.05, wEnd),
    };
  });
}

export function buildPhrasesFromImportedCues(
  cues: RawSubtitleCue[],
  options: {
    offsetSeconds: number;
    splitByWords: boolean;
    wordsPerPhrase: number;
    clipToRange: boolean;
    maxDurationSeconds: number;
  }
): SubtitlePhrase[] {
  const { offsetSeconds, splitByWords, wordsPerPhrase, clipToRange, maxDurationSeconds } = options;
  const safeWordsPerPhrase = Math.max(1, Math.min(20, wordsPerPhrase || 4));
  const phrases: SubtitlePhrase[] = [];

  for (const cue of cues) {
    let shiftedStart = cue.start + offsetSeconds;
    let shiftedEnd = cue.end + offsetSeconds;

    if (shiftedEnd <= 0) continue;
    if (shiftedStart < 0) shiftedStart = 0;

    if (clipToRange && maxDurationSeconds > 0) {
      if (shiftedStart >= maxDurationSeconds) continue;
      if (shiftedEnd > maxDurationSeconds) shiftedEnd = maxDurationSeconds;
    }

    if (shiftedEnd <= shiftedStart) {
      shiftedEnd = shiftedStart + 0.25;
    }

    const tokens = cue.text.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;

    if (!splitByWords || tokens.length <= safeWordsPerPhrase) {
      phrases.push({
        index: phrases.length + 1,
        start: Number(shiftedStart.toFixed(3)),
        end: Number(shiftedEnd.toFixed(3)),
        text: tokens.join(" "),
        words: distributeWordsTiming(tokens, shiftedStart, shiftedEnd),
      });
      continue;
    }

    // Split longer DaVinci Resolve blocks into short viral chunks while preserving proportional timing
    const wordTimings = distributeWordsTiming(tokens, shiftedStart, shiftedEnd);
    for (let i = 0; i < wordTimings.length; i += safeWordsPerPhrase) {
      const chunk = wordTimings.slice(i, i + safeWordsPerPhrase);
      if (chunk.length === 0) continue;
      const chunkStart = chunk[0].start;
      const chunkEnd = Math.max(chunk[chunk.length - 1].end, chunkStart + 0.2);
      phrases.push({
        index: phrases.length + 1,
        start: Number(chunkStart.toFixed(3)),
        end: Number(chunkEnd.toFixed(3)),
        text: chunk.map((w) => w.word).join(" "),
        words: chunk,
      });
    }
  }

  return phrases;
}

function splitWordsBalanced(words: string[], numLines: number): string[][] {
  const n = words.length;
  const k = Math.max(1, Math.min(numLines, n));
  if (k <= 1) return [words];

  // Prefix sums of character lengths (including 1 space between words)
  const prefix = new Array<number>(n + 1).fill(0);
  for (let i = 0; i < n; i++) {
    prefix[i + 1] = prefix[i] + words[i].length;
  }
  const segLen = (i: number, j: number): number => {
    if (j <= i) return 0;
    return prefix[j] - prefix[i] + (j - i - 1);
  };

  // DP: dp[lines][endIdx] = min possible max-line-length
  const INF = 1e9;
  const dp: number[][] = Array.from({ length: k + 1 }, () => Array(n + 1).fill(INF));
  const splitIdx: number[][] = Array.from({ length: k + 1 }, () => Array(n + 1).fill(0));
  dp[0][0] = 0;

  for (let lines = 1; lines <= k; lines++) {
    for (let end = lines; end <= n; end++) {
      for (let prev = lines - 1; prev < end; prev++) {
        const cost = Math.max(dp[lines - 1][prev], segLen(prev, end));
        if (cost < dp[lines][end]) {
          dp[lines][end] = cost;
          splitIdx[lines][end] = prev;
        }
      }
    }
  }

  const result: string[][] = [];
  let currEnd = n;
  for (let lines = k; lines >= 1; lines--) {
    const start = splitIdx[lines][currEnd];
    result.unshift(words.slice(start, currEnd));
    currEnd = start;
  }
  return result;
}

export function splitWordsIntoLines(
  words: string[],
  maxLines: number,
  mode: "balanced" | "auto",
  fontSize: number,
  aspectRatio: "9:16" | "16:9" | "4:5" | "1:1"
): string[][] {
  if (words.length === 0) return [];
  const targetLines = Math.max(1, Math.min(4, maxLines || 1));
  if (targetLines === 1 || words.length <= 1) return [words];

  if (mode === "balanced") {
    return splitWordsBalanced(words, targetLines);
  }

  const playResX = aspectRatio === "16:9" ? 1920 : 1080;
  const effFontSize = aspectRatio === "16:9" && fontSize >= 64 ? fontSize * 0.75 : fontSize;
  const maxWidthPx = playResX * (aspectRatio === "16:9" ? 0.80 : 0.84);
  const approxCharW = Math.max(8, effFontSize * 0.56);

  let neededLines = 1;
  let currentLineChars = 0;
  for (let i = 0; i < words.length; i++) {
    const wLen = words[i].length;
    const nextChars = currentLineChars === 0 ? wLen : currentLineChars + 1 + wLen;
    if (currentLineChars > 0 && nextChars * approxCharW > maxWidthPx && neededLines < targetLines) {
      neededLines++;
      currentLineChars = wLen;
    } else {
      currentLineChars = nextChars;
    }
  }

  return splitWordsBalanced(words, neededLines);
}
