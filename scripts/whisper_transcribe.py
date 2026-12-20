import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

# Windows CUDA DLL discovery (DaVinci Resolve / NVIDIA Audio Effects SDK / CUDA Toolkit)
if sys.platform == "win32":
    cuda_dirs = [
        r"C:\Program Files\Blackmagic Design\DaVinci Resolve",
        r"C:\Program Files\NVIDIA Corporation\NVIDIA Audio Effects SDK",
        r"C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA\v12.0\bin",
        r"C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA\v12.1\bin",
        r"C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA\v12.2\bin",
        r"C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA\v12.3\bin",
        r"C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA\v12.4\bin",
        r"C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA\v12.5\bin",
        r"C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA\v12.6\bin",
    ]
    for d in cuda_dirs:
        if os.path.exists(d):
            try:
                os.add_dll_directory(d)
            except Exception:
                pass
            os.environ["PATH"] = d + os.pathsep + os.environ.get("PATH", "")

def parse_args():
    parser = argparse.ArgumentParser(description="TwikHub AI Whisper Subtitle Generator & Dynamic ASS Styler")
    parser.add_argument("--ffmpeg-bin", default="", help="Path to ffmpeg executable")
    parser.add_argument("--video", default="", help="Path to input video file")
    parser.add_argument("--start", type=float, default=0.0, help="Start seconds")
    parser.add_argument("--end", type=float, default=0.0, help="End seconds")
    parser.add_argument("--output-json", required=True, help="Path to save output JSON")
    parser.add_argument("--output-ass", required=True, help="Path to save output ASS subtitle file")
    parser.add_argument("--model", default="large-v3-turbo", help="Whisper model name (tiny, base, small, medium, large-v3-turbo)")
    parser.add_argument("--language", default="auto", help="Language code (es, en, etc.) or auto")
    parser.add_argument("--style", default="hormozi", help="Subtitle style preset (hormozi, mrbeast, kick, twitch, classic, purple_badge, custom)")
    parser.add_argument("--words-per-phrase", type=int, default=4, help="Target words per subtitle phrase")
    parser.add_argument("--max-lines", type=int, default=1, help="Maximum lines per subtitle phrase (1-4)")
    parser.add_argument("--line-wrap-mode", default="balanced", help="Line wrap mode: balanced or auto")
    parser.add_argument("--position-x", type=float, default=None, help="Horizontal position ratio (0.05 to 0.95)")
    parser.add_argument("--position-y", type=float, default=None, help="Vertical position ratio (0.05 to 0.95)")
    parser.add_argument("--font-name", default=None, help="Font family name")
    parser.add_argument("--font-size", type=int, default=None, help="Font size in pixels")
    parser.add_argument("--primary-color", default=None, help="Primary text color hex (#FFFFFF)")
    parser.add_argument("--secondary-color", default=None, help="Active word / highlight color hex (#FFFF00)")
    parser.add_argument("--outline-color", default=None, help="Outline border color hex (#000000)")
    parser.add_argument("--outline-width", type=float, default=None, help="Outline border width")
    parser.add_argument("--uppercase", type=int, default=None, help="Convert text to uppercase (1 or 0)")
    parser.add_argument("--highlight-mode", default=None, help="Highlight mode: text_color or box")
    parser.add_argument("--animation", default=None, help="Active word animation: bounce, pop_in, none")
    parser.add_argument("--phrases-json", default="", help="Optional JSON string or file path containing pre-edited phrases to restyle without transcribing")
    parser.add_argument("--gemini-api-key", default="", help="Google Gemini API Key for cloud transcription")
    parser.add_argument("--groq-api-key", default="", help="Groq Cloud API Key for Whisper Large-v3 cloud transcription")
    parser.add_argument("--aspect-ratio", default="9:16", help="Aspect ratio for subtitle rendering (9:16 or 16:9)")
    parser.add_argument("--canvas-width", type=int, default=0, help="Canvas width (e.g. 1920 for 16:9, 1080 for 9:16)")
    parser.add_argument("--canvas-height", type=int, default=0, help="Canvas height (e.g. 1080 for 16:9, 1920 for 9:16)")
    return parser.parse_args()

def resolve_ffmpeg_bin(explicit_bin=""):
    candidates = [
        explicit_bin,
        os.environ.get("TWIKHUB_FFMPEG_BIN", ""),
        shutil.which("ffmpeg"),
        r"C:\ffmpeg\bin\ffmpeg.exe",
        "ffmpeg",
    ]
    for cand in candidates:
        if cand and (os.path.exists(cand) or cand == "ffmpeg"):
            return cand
    return "ffmpeg"

def escape_ass_text(text):
    if not text:
        return ""
    return text.replace("{", r"\{").replace("}", r"\}")

def build_transcription_prompt(language):
    lang = (language or "auto").strip().lower()
    if lang == "es":
        return "Transcripción verbatim clara con puntuación natural y términos de streaming o gaming."
    if lang == "en":
        return "Clean verbatim transcript with natural punctuation and streaming or gaming terminology."
    return ""

def hex_to_ass(hex_str, default="&H00FFFFFF"):
    if not hex_str:
        return default
    c = hex_str.strip().lstrip("#")
    if len(c) == 6:
        r = c[0:2]
        g = c[2:4]
        b = c[4:6]
        return f"&H00{b.upper()}{g.upper()}{r.upper()}"
    elif len(c) == 8:
        # Alpha + RGB or RGBA -> ASS is &HAABBGGRR
        a = c[0:2]
        r = c[2:4]
        g = c[4:6]
        b = c[6:8]
        return f"&H{a.upper()}{b.upper()}{g.upper()}{r.upper()}"
    return default

def format_ass_time(seconds):
    seconds = max(0.0, float(seconds))
    h = int(seconds // 3600)
    m = int((seconds % 3600) // 60)
    s = seconds % 60
    return f"{h:d}:{m:02d}:{s:05.2f}"

def format_srt_time(seconds):
    seconds = max(0.0, float(seconds))
    h = int(seconds // 3600)
    m = int((seconds % 3600) // 60)
    s = int(seconds % 60)
    ms = int(round((seconds - int(seconds)) * 1000))
    if ms >= 1000:
        s += 1
        ms = 0
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"

def extract_audio(video_path, start_sec, end_sec, temp_wav, ffmpeg_bin="ffmpeg"):
    ffmpeg_bin = resolve_ffmpeg_bin(ffmpeg_bin)
    
    cmd = [
        ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
        "-ss", f"{start_sec:.3f}",
        "-to", f"{end_sec:.3f}",
        "-i", video_path,
        "-vn",
        "-af", "highpass=f=70",
        "-ar", "16000",
        "-ac", "1",
        "-c:a", "pcm_s16le",
        temp_wav
    ]
    creation_flags = 0x08000000 if sys.platform == "win32" else 0
    res = subprocess.run(cmd, capture_output=True, creationflags=creation_flags)
    if res.returncode != 0 or not os.path.exists(temp_wav):
        raise RuntimeError(f"FFmpeg audio extraction failed: {res.stderr.decode('utf-8', errors='ignore')}")

def make_ass_centered_rounded_box(w, h, r):
    hw = w / 2.0
    hh = h / 2.0
    r = max(1.0, min(float(r), hw, hh))
    k = r * 0.55228475
    return (
        f"m {-hw + r:.1f} {-hh:.1f} "
        f"l {hw - r:.1f} {-hh:.1f} "
        f"b {hw - r + k:.1f} {-hh:.1f} {hw:.1f} {-hh + r - k:.1f} {hw:.1f} {-hh + r:.1f} "
        f"l {hw:.1f} {hh - r:.1f} "
        f"b {hw:.1f} {hh - r + k:.1f} {hw - r + k:.1f} {hh:.1f} {hw - r:.1f} {hh:.1f} "
        f"l {-hw + r:.1f} {hh:.1f} "
        f"b {-hw + r - k:.1f} {hh:.1f} {-hw:.1f} {hh - r + k:.1f} {-hw:.1f} {hh - r:.1f} "
        f"l {-hw:.1f} {-hh + r:.1f} "
        f"b {-hw:.1f} {-hh + r - k:.1f} {-hw + r - k:.1f} {-hh:.1f} {-hw + r:.1f} {-hh:.1f}"
    )

def _resolve_font_path(font_name):
    script_dir = os.path.dirname(os.path.abspath(__file__))
    project_root = os.path.dirname(script_dir)
    search_dirs = [
        os.path.join(project_root, "resources", "fonts"),
        os.path.join(project_root, "src", "assets", "fonts"),
        r"C:\Windows\Fonts",
    ]
    local_app_data = os.environ.get("LOCALAPPDATA", "")
    if local_app_data:
        user_fonts = os.path.join(local_app_data, "Microsoft", "Windows", "Fonts")
        if os.path.exists(user_fonts):
            search_dirs.append(user_fonts)

    fn_low = font_name.lower().replace(" ", "").replace("-", "")
    font_path = None

    for sdir in search_dirs:
        if not os.path.exists(sdir):
            continue
        font_map = {
            "poppins": os.path.join(sdir, "Poppins-Bold.ttf"),
            "roboto": os.path.join(sdir, "Roboto-Bold.ttf"),
            "impact": os.path.join(sdir, "impact.ttf"),
            "montserrat": os.path.join(sdir, "Montserrat-Bold.ttf"),
            "anton": os.path.join(sdir, "Anton-Regular.ttf"),
            "archivoblack": os.path.join(sdir, "ArchivoBlack-Regular.ttf"),
            "bangers": os.path.join(sdir, "Bangers-Regular.ttf"),
            "bebasneue": os.path.join(sdir, "BebasNeue-Regular.ttf"),
            "komikaaxis": os.path.join(sdir, "KomikaAxis.ttf"),
            "luckiestguy": os.path.join(sdir, "LuckiestGuy-Regular.ttf"),
            "oswald": os.path.join(sdir, "Oswald-Bold.ttf"),
            "outfit": os.path.join(sdir, "Outfit-ExtraBold.ttf"),
            "permanentmarker": os.path.join(sdir, "PermanentMarker-Regular.ttf"),
            "playfairdisplay": os.path.join(sdir, "PlayfairDisplay-ExtraBold.ttf"),
            "rubik": os.path.join(sdir, "Rubik-ExtraBold.ttf"),
            "titanone": os.path.join(sdir, "TitanOne-Regular.ttf"),
            "caveat": os.path.join(sdir, "Caveat-Bold.ttf"),
            "arialblack": os.path.join(sdir, "ariblk.ttf"),
            "arial": os.path.join(sdir, "arialbd.ttf"),
            "segoeui": os.path.join(sdir, "segoeuib.ttf"),
            "trebuchetms": os.path.join(sdir, "trebucbd.ttf"),
            "verdana": os.path.join(sdir, "verdanab.ttf"),
        }
        cand = font_map.get(fn_low)
        if cand and os.path.exists(cand):
            font_path = cand
            break

        if not font_path and os.path.exists(sdir):
            for f in os.listdir(sdir):
                f_clean = f.lower().replace(" ", "").replace("-", "")
                if fn_low in f_clean and any(b in f_clean for b in ["bold", "bd", "black"]):
                    font_path = os.path.join(sdir, f)
                    break
            if not font_path:
                for f in os.listdir(sdir):
                    if fn_low in f.lower().replace(" ", "").replace("-", ""):
                        font_path = os.path.join(sdir, f)
                        break
        if font_path:
            break

    if not font_path or not os.path.exists(font_path):
        font_path = r"C:\Windows\Fonts\arialbd.ttf"
    return font_path

def _measure_text_width(text, font_name, ass_font_size):
    eff_font_size = ass_font_size * 0.828
    try:
        from PIL import ImageFont
        font = ImageFont.truetype(_resolve_font_path(font_name), eff_font_size)
        return float(font.getlength(text))
    except Exception:
        return float(len(text)) * (eff_font_size * 0.55)

def _split_words_balanced(words, num_lines, font_name, ass_font_size):
    n = len(words)
    k = max(1, min(num_lines, n))
    if k <= 1:
        return [words]

    # Precompute segment pixel widths for visually balanced centered lines
    seg_w = {}
    for i in range(n):
        for j in range(i + 1, n + 1):
            seg_w[(i, j)] = _measure_text_width(" ".join(words[i:j]), font_name, ass_font_size)

    inf = 1e12
    dp = [[inf] * (n + 1) for _ in range(k + 1)]
    split_idx = [[0] * (n + 1) for _ in range(k + 1)]
    dp[0][0] = 0.0

    for lines in range(1, k + 1):
        for end in range(lines, n + 1):
            for prev in range(lines - 1, end):
                cost = max(dp[lines - 1][prev], seg_w[(prev, end)])
                if cost < dp[lines][end]:
                    dp[lines][end] = cost
                    split_idx[lines][end] = prev

    result = []
    curr_end = n
    for lines in range(k, 0, -1):
        start = split_idx[lines][curr_end]
        result.insert(0, words[start:curr_end])
        curr_end = start
    return result

def split_words_into_lines(words, max_lines, wrap_mode, font_name, ass_font_size, play_res_x, aspect_ratio):
    if not words:
        return []
    target_lines = max(1, min(4, int(max_lines or 1)))
    if target_lines == 1 or len(words) <= 1:
        return [words]

    if wrap_mode != "auto":
        return _split_words_balanced(words, target_lines, font_name, ass_font_size)

    max_width_px = float(play_res_x) * (0.80 if aspect_ratio == "16:9" else 0.84)
    needed_lines = 1
    current_line = ""
    for w in words:
        candidate = w if not current_line else f"{current_line} {w}"
        if current_line and _measure_text_width(candidate, font_name, ass_font_size) > max_width_px and needed_lines < target_lines:
            needed_lines += 1
            current_line = w
        else:
            current_line = candidate

    return _split_words_balanced(words, needed_lines, font_name, ass_font_size)

def get_font_and_metrics(font_name, font_size, words, active_i):
    font_path = _resolve_font_path(font_name)

    # Windows GDI / DirectWrite / libass uses font cell height (ascent + descent)
    # whereas FreeType/PIL uses EM square. Scaling by 0.828 matches DirectWrite width exactly.
    eff_font_size = font_size * 0.828

    try:
        from PIL import ImageFont
        font = ImageFont.truetype(font_path, eff_font_size)
        full_text = " ".join(words)
        full_w = int(round(font.getlength(full_text)))
        prefix_str = " ".join(words[:active_i]) + (" " if active_i > 0 else "")
        prefix_w = int(round(font.getlength(prefix_str))) if active_i > 0 else 0
        target_word = words[active_i]
        word_w = int(round(font.getlength(target_word)))
        ascent, descent = font.getmetrics()
        return {
            "full_w": full_w,
            "prefix_w": prefix_w,
            "word_w": word_w,
            "ascent": ascent,
            "descent": descent,
            "height": ascent + descent
        }
    except Exception:
        char_w = eff_font_size * 0.55
        full_text = " ".join(words)
        prefix_str = " ".join(words[:active_i]) + (" " if active_i > 0 else "")
        return {
            "full_w": int(len(full_text) * char_w),
            "prefix_w": int(len(prefix_str) * char_w),
            "word_w": int(len(words[active_i]) * char_w),
            "ascent": int(eff_font_size * 0.8),
            "descent": int(eff_font_size * 0.2),
            "height": int(eff_font_size * 1.0)
        }

def clean_streamer_words(word):
    return word.strip()

def build_ass_and_srt(phrases, style_params, output_ass, output_srt):
    font_name = style_params["font_name"]
    font_size = style_params["font_size"]
    primary_ass = hex_to_ass(style_params["primary_color"], "&H00FFFFFF")
    secondary_ass = hex_to_ass(style_params["secondary_color"], "&H0000FFFF")
    outline_ass = hex_to_ass(style_params["outline_color"], "&H00000000")
    outline_w = style_params["outline_width"]
    pos_x_ratio = style_params["position_x"]
    pos_y_ratio = style_params["position_y"]
    uppercase = style_params["uppercase"]
    highlight_mode = style_params["highlight_mode"]
    animation = style_params["animation"]
    aspect_ratio = style_params.get("aspect_ratio", "9:16")
    max_lines = max(1, min(4, int(style_params.get("max_lines", 1) or 1)))
    line_wrap_mode = style_params.get("line_wrap_mode", "balanced")
    cw = style_params.get("canvas_width", 0)
    ch = style_params.get("canvas_height", 0)

    if cw and ch and cw > 0 and ch > 0:
        play_res_x = cw
        play_res_y = ch
    elif aspect_ratio == "16:9":
        play_res_x = 1920
        play_res_y = 1080
    elif aspect_ratio == "4:5":
        play_res_x = 1080
        play_res_y = 1350
    elif aspect_ratio == "1:1":
        play_res_x = 1080
        play_res_y = 1080
    else:
        play_res_x = 1080
        play_res_y = 1920

    # Auto-adjust font size if target is 16:9 (1080p vertical resolution vs 1920p)
    if play_res_y == 1080 and font_size >= 64:
        font_size = int(round(font_size * 0.75))
        outline_w = max(2.0, outline_w * 0.75)

    # libass interprets ASS Fontsize as font cell height (ascent + descent),
    # which renders ~0.828x smaller than CSS EM-square font-size used in the preview.
    ass_font_size = max(12, int(round(font_size / 0.828)))

    px = int(round(play_res_x * pos_x_ratio))
    py = int(round(play_res_y * pos_y_ratio))

    box_style_def = ""
    if highlight_mode == "box":
        box_style_def = f"Style: BoxBg,{font_name},{ass_font_size},{secondary_ass},{secondary_ass},&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1\n"

    ass_header = f"""[Script Info]
Title: TwikHub Dynamic AI Subtitles
ScriptType: v4.00+
WrapStyle: 0
ScaledBorderAndShadow: yes
YCbCr Matrix: TV.709
PlayResX: {play_res_x}
PlayResY: {play_res_y}

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,{font_name},{ass_font_size},{primary_ass},{secondary_ass},{outline_ass},&H80000000,-1,0,0,0,100,100,0,0,1,{outline_w:.1f},2.0,2,20,20,50,1
{box_style_def}
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    ass_events = []
    srt_events = []
    srt_idx = 1

    for phrase in phrases:
        p_text = phrase.get("text", "").strip()
        if uppercase:
            p_text = p_text.upper()
        p_start = phrase.get("start", 0.0)
        p_end = phrase.get("end", p_start + 1.0)
        w_list = phrase.get("words", [])

        if not p_text:
            continue

        # Keep w_list in sync with edited phrase text
        p_tokens = p_text.split()
        if p_tokens:
            combined_w = " ".join(w.get("word", "") for w in w_list).strip()
            raw_orig = phrase.get("text", "").strip()
            if not w_list or len(w_list) != len(p_tokens) or combined_w.lower() != raw_orig.lower():
                step = (p_end - p_start) / max(1, len(p_tokens))
                w_list = [
                    {"word": tok, "start": p_start + i * step, "end": p_start + (i + 1) * step}
                    for i, tok in enumerate(p_tokens)
                ]

        # Split words into centered lines according to max_lines & line_wrap_mode
        words_for_lines = [
            (w.get("word", "").upper() if uppercase else w.get("word", ""))
            for w in w_list
        ] if w_list else p_tokens
        lines_words = split_words_into_lines(
            words_for_lines, max_lines, line_wrap_mode, font_name, ass_font_size, play_res_x, aspect_ratio
        ) if words_for_lines else []

        # SRT Event
        srt_text = "\n".join(" ".join(lw) for lw in lines_words) if lines_words else p_text
        srt_events.append(f"{srt_idx}\n{format_srt_time(p_start)} --> {format_srt_time(p_end)}\n{srt_text}\n")
        srt_idx += 1

        if not w_list:
            # Simple line without word breakdown
            pos_tag = f"{{\\an2\\pos({px},{py})}}"
            ass_body = "\\N".join(escape_ass_text(" ".join(lw)) for lw in lines_words) if lines_words else escape_ass_text(p_text)
            ass_events.append(f"Dialogue: 0,{format_ass_time(p_start)},{format_ass_time(p_end)},Default,,0,0,0,,{pos_tag}{ass_body}")
            continue

        # Precompute (line_idx, local_idx) for each global word index
        word_line_map = []
        for l_idx, lw in enumerate(lines_words):
            for w_idx in range(len(lw)):
                word_line_map.append((l_idx, w_idx))

        # Word-by-word active highlight for each word within the phrase
        for active_i, active_w in enumerate(w_list):
            t_start = active_w.get("start", p_start)
            if active_i < len(w_list) - 1:
                t_end = min(active_w.get("end", t_start + 0.3), w_list[active_i + 1].get("start", t_start + 0.4))
            else:
                t_end = p_end

            if t_end <= t_start:
                t_end = min(p_end, t_start + 0.25) if p_end > t_start else t_start + 0.05

            # Word animation tag (subtle scaling so center alignment does not jitter neighboring words)
            if animation == "bounce":
                active_anim_tag = f"{{\\c{secondary_ass}\\fscx114\\fscy114\\t(0,70,\\fscx96\\fscy96)\\t(70,140,\\fscx100\\fscy100)}}"
            elif animation == "pop_in":
                active_anim_tag = f"{{\\c{secondary_ass}\\fscx112\\fscy112\\t(0,100,\\fscx100\\fscy100)}}"
            else:
                active_anim_tag = f"{{\\c{secondary_ass}}}"

            restore_tag = f"{{\\c{primary_ass}\\fscx100\\fscy100}}"

            # Box badge mode
            if highlight_mode == "box":
                active_line_idx, active_local_i = word_line_map[active_i] if active_i < len(word_line_map) else (0, active_i)
                active_line_words = lines_words[active_line_idx] if lines_words else words_for_lines
                metrics = get_font_and_metrics(font_name, ass_font_size, active_line_words, active_local_i)
                pad_x = max(14, int(font_size * 0.22))
                pad_y = max(8, int(font_size * 0.14))
                box_w = metrics["word_w"] + 2 * pad_x
                box_h = metrics["height"] + 2 * pad_y
                radius = max(8, int(font_size * 0.20))

                text_start_x = px - (metrics["full_w"] // 2)
                word_x = text_start_x + metrics["prefix_w"]
                
                # Center coordinates:
                box_cx = word_x + (metrics["word_w"] // 2)
                # In ASS \an2 text, py is the bottom line's baseline. Upper lines sit (num_lines - 1 - line_idx) * height above.
                num_lines = max(1, len(lines_words))
                line_baseline_y = py - (num_lines - 1 - active_line_idx) * metrics["height"]
                box_cy = line_baseline_y - int(round(metrics["ascent"] * 0.46))

                vec_box = make_ass_centered_rounded_box(box_w, box_h, radius)

                # Synchronous box animation matching active word animation
                if animation == "bounce":
                    box_anim = f"\\org({box_cx},{box_cy})\\fscx112\\fscy112\\t(0,70,\\fscx96\\fscy96)\\t(70,140,\\fscx100\\fscy100)"
                    word_anim = "\\fscx112\\fscy112\\t(0,70,\\fscx96\\fscy96)\\t(70,140,\\fscx100\\fscy100)"
                elif animation == "pop_in":
                    box_anim = f"\\org({box_cx},{box_cy})\\fscx110\\fscy110\\t(0,100,\\fscx100\\fscy100)"
                    word_anim = "\\fscx110\\fscy110\\t(0,100,\\fscx100\\fscy100)"
                else:
                    box_anim = ""
                    word_anim = ""

                # Background layer (Layer 0) - MUST use \an7 so drawing center (0, 0) is placed at (box_cx, box_cy)
                ass_events.append(
                    f"Dialogue: 0,{format_ass_time(t_start)},{format_ass_time(t_end)},BoxBg,,0,0,0,,{{\\an7\\pos({box_cx},{box_cy}){box_anim}\\p1}}{vec_box}{{\\p0}}"
                )

            # Foreground multi-line text with highlighted active word (Layer 1)
            ass_line_strings = []
            global_word_idx = 0
            for lw in (lines_words if lines_words else [words_for_lines]):
                line_parts = []
                for raw_w in lw:
                    safe_w = escape_ass_text(raw_w)
                    if global_word_idx == active_i:
                        if highlight_mode == "box":
                            # In Box mode: word inside badge is primary color (White) with clean thin outline and matching pop/bounce animation
                            line_parts.append(f"{{{word_anim}\\c{primary_ass}\\bord1.5\\3c{outline_ass}}}{safe_w}{{\\c{primary_ass}\\bord{outline_w:.1f}\\3c{outline_ass}}}")
                        else:
                            line_parts.append(f"{active_anim_tag}{safe_w}{restore_tag}")
                    else:
                        line_parts.append(safe_w)
                    global_word_idx += 1
                ass_line_strings.append(" ".join(line_parts))

            dialogue_text = "\\N".join(ass_line_strings)
            pos_tag = f"{{\\an2\\pos({px},{py})}}"
            ass_events.append(
                f"Dialogue: 1,{format_ass_time(t_start)},{format_ass_time(t_end)},Default,,0,0,0,,{pos_tag}{dialogue_text}"
            )

    os.makedirs(os.path.dirname(os.path.abspath(output_ass)), exist_ok=True)
    with open(output_ass, "w", encoding="utf-8") as f:
        f.write(ass_header + "\n".join(ass_events) + "\n")

    os.makedirs(os.path.dirname(os.path.abspath(output_srt)), exist_ok=True)
    with open(output_srt, "w", encoding="utf-8") as f:
        f.write("\n".join(srt_events) + "\n")

def apply_phrase_context_fixes(p_text, cw_list, uppercase=True):
    return p_text

def transcribe_with_groq(temp_wav, model_name, api_key, language, words_per_phrase, uppercase=True, ffmpeg_bin="ffmpeg"):
    import requests

    api_key = (api_key or "").strip()
    if not api_key:
        raise ValueError("No se ha proporcionado una API Key de Groq. Por favor introduce tu API Key gratuita en TwikHub (obténla gratis en console.groq.com).")

    ffmpeg_bin = resolve_ffmpeg_bin(ffmpeg_bin)

    # Compress audio to high-quality MP3 (128k mono, full frequencies)
    mp3_path = os.path.splitext(temp_wav)[0] + "_groq.mp3"
    conv_cmd = [
        ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
        "-i", temp_wav,
        "-vn",
        "-ac", "1",
        "-ar", "16000",
        "-ab", "128k",
        mp3_path
    ]
    creation_flags = 0x08000000 if sys.platform == "win32" else 0
    subprocess.run(conv_cmd, capture_output=True, creationflags=creation_flags)

    audio_file_to_send = mp3_path if os.path.exists(mp3_path) else temp_wav

    # Normalize Groq model name
    groq_model = "whisper-large-v3"
    if "turbo" in model_name:
        groq_model = "whisper-large-v3-turbo"

    streamer_prompt = build_transcription_prompt(language)

    try:
        url = "https://api.groq.com/openai/v1/audio/transcriptions"
        headers = {
            "Authorization": f"Bearer {api_key}"
        }
        with open(audio_file_to_send, "rb") as af:
            files = {
                "file": ("audio.mp3", af, "audio/mpeg")
            }
            data = {
                "model": groq_model,
                "response_format": "verbose_json",
                "timestamp_granularities[]": "word",
                "temperature": 0.0,
            }
            if streamer_prompt:
                data["prompt"] = streamer_prompt
            if language and language != "auto":
                data["language"] = language

            resp = requests.post(url, headers=headers, files=files, data=data, timeout=120)

        if resp.status_code != 200:
            err_msg = resp.text
            try:
                err_data = resp.json()
                err_msg = err_data.get("error", {}).get("message", err_msg)
            except Exception:
                pass
            raise RuntimeError(f"Error de Groq ({resp.status_code}): {err_msg}")

        resp_json = resp.json()
        detected_lang = resp_json.get("language", "es")
        raw_words = resp_json.get("words", [])

        if not raw_words:
            for seg in resp_json.get("segments", []):
                seg_words = seg.get("words", [])
                if seg_words:
                    raw_words.extend(seg_words)
                else:
                    seg_text = seg.get("text", "").strip()
                    tokens = seg_text.split()
                    s_start = float(seg.get("start", 0.0))
                    s_end = float(seg.get("end", s_start + 1.0))
                    step = (s_end - s_start) / max(1, len(tokens))
                    for i, tok in enumerate(tokens):
                        raw_words.append({
                            "word": tok,
                            "start": s_start + i * step,
                            "end": s_start + (i + 1) * step
                        })

        all_words = []
        for w in raw_words:
            w_text = clean_streamer_words(w.get("word", "").strip())
            if w_text:
                all_words.append({
                    "word": w_text.upper() if uppercase else w_text,
                    "start": round(float(w.get("start", 0.0)), 2),
                    "end": round(float(w.get("end", 0.0)), 2)
                })

        phrases = []
        target_words = max(1, min(20, words_per_phrase))
        curr_words = []
        for w in all_words:
            curr_words.append(w)
            is_break = len(curr_words) >= target_words
            if len(curr_words) > 1 and curr_words[-1]["start"] - curr_words[-2]["end"] > 0.6:
                is_break = True

            if is_break:
                p_start = curr_words[0]["start"]
                p_end = curr_words[-1]["end"]
                p_text = " ".join([cw["word"] for cw in curr_words])
                p_text = apply_phrase_context_fixes(p_text, curr_words, uppercase)
                if not phrases or phrases[-1]["text"].strip().lower() != p_text.strip().lower():
                    phrases.append({
                        "index": len(phrases) + 1,
                        "start": p_start,
                        "end": max(p_end, p_start + 0.3),
                        "text": p_text,
                        "words": curr_words[:]
                    })
                curr_words = []

        if curr_words:
            p_start = curr_words[0]["start"]
            p_end = curr_words[-1]["end"]
            p_text = " ".join([cw["word"] for cw in curr_words])
            p_text = apply_phrase_context_fixes(p_text, curr_words, uppercase)
            if not phrases or phrases[-1]["text"].strip().lower() != p_text.strip().lower():
                phrases.append({
                    "index": len(phrases) + 1,
                    "start": p_start,
                    "end": max(p_end, p_start + 0.3),
                    "text": p_text,
                    "words": curr_words[:]
                })

        return phrases, detected_lang

    finally:
        if os.path.exists(mp3_path):
            try:
                os.remove(mp3_path)
            except Exception:
                pass

def transcribe_with_gemini(temp_wav, model_name, api_key, language, words_per_phrase, uppercase=True, ffmpeg_bin="ffmpeg"):
    import urllib.request
    import urllib.error
    import base64
    import wave
    import math
    import concurrent.futures

    api_key = (api_key or "").strip()
    if not api_key:
        raise ValueError("No se ha proporcionado una API Key de Google Gemini. Por favor introduce tu API Key gratuita en TwikHub.")

    ffmpeg_bin = resolve_ffmpeg_bin(ffmpeg_bin)

    creation_flags = 0x08000000 if sys.platform == "win32" else 0

    # 1. Determine total audio duration safely
    total_duration = 0.0
    try:
        with wave.open(temp_wav, "rb") as wf:
            frames = wf.getnframes()
            rate = wf.getframerate()
            if rate > 0:
                total_duration = frames / float(rate)
    except Exception:
        total_duration = 0.0

    if total_duration <= 0.0:
        try:
            ff_dir = os.path.dirname(ffmpeg_bin)
            ff_base = os.path.basename(ffmpeg_bin)
            probe_base = "ffprobe.exe" if ff_base.lower().endswith(".exe") else "ffprobe"
            ffprobe_bin = os.path.join(ff_dir, probe_base) if ff_dir else probe_base
            probe_cmd = [
                ffprobe_bin, "-v", "error", "-show_entries", "format=duration",
                "-of", "default=noprint_wrappers=1:nokey=1", temp_wav
            ]
            probe_res = subprocess.run(probe_cmd, capture_output=True, text=True, creationflags=creation_flags)
            if probe_res.returncode == 0:
                total_duration = float(probe_res.stdout.strip())
        except Exception:
            total_duration = 0.0

    target_model = (model_name or "").strip()
    if target_model in ["gemini-flash", "gemini", "gemini-3.8-flash", ""]:
        target_model = "gemini-2.5-flash"

    lang_hint = f"The audio language is primarily '{language}'." if language and language != "auto" else "Detect the spoken language automatically (e.g. Spanish, English)."

    prompt = f"""You are a professional audio transcription engine for video subtitles.
{lang_hint}
Transcribe the speech in this audio track verbatim, capturing every word spoken accurately.
Preserve proper nouns, creator handles, and technical or gaming terms accurately without translating them into unrelated words. Do not transcribe silent pauses or background music.
Divide the transcription into short subtitle phrases suitable for dynamic subtitles (approximately {words_per_phrase} words per phrase).
Provide accurate 'start' and 'end' timestamps in seconds (float) for every phrase, relative to the start of this audio clip (0.00s).
Also break down each phrase into its individual 'words' with their approximate 'start' and 'end' timestamps.

Return ONLY a valid JSON object matching this schema:
{{
  "language": "es",
  "phrases": [
    {{
      "start": 0.00,
      "end": 1.25,
      "text": "Frase de ejemplo",
      "words": [
        {{"word": "Frase", "start": 0.00, "end": 0.40}},
        {{"word": "de", "start": 0.40, "end": 0.65}},
        {{"word": "ejemplo", "start": 0.65, "end": 1.25}}
      ]
    }}
  ]
}}"""

    # 2. Discover available models dynamically from Google AI Studio ModelService.ListModels
    def discover_gemini_models(api_key):
        discovered = []
        for ver in ["v1beta", "v1"]:
            try:
                url = f"https://generativelanguage.googleapis.com/{ver}/models"
                req = urllib.request.Request(
                    url,
                    headers={
                        "Content-Type": "application/json",
                        "x-goog-api-key": api_key,
                    },
                )
                with urllib.request.urlopen(req, timeout=10) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                    for m in data.get("models", []):
                        methods = m.get("supportedGenerationMethods", [])
                        name = m.get("name", "")
                        if "generateContent" in methods and "gemini" in name:
                            clean_name = name.replace("models/", "")
                            discovered.append((clean_name, ver))
                if discovered:
                    break
            except Exception:
                pass
        return discovered

    discovered_models = discover_gemini_models(api_key)

    # Build prioritized candidate list (model_name, api_version)
    def build_candidate_list(preferred_model, discovered):
        candidates = []
        if discovered:
            # Exact match
            for m, ver in discovered:
                if m == preferred_model and (m, ver) not in candidates:
                    candidates.append((m, ver))
            # Core name match (e.g. gemini-1.5-flash-latest, gemini-1.5-flash-002, 001)
            pref_core = preferred_model.replace("-flash", "").replace("-pro", "")
            for m, ver in discovered:
                if pref_core in m and "flash" in m and (m, ver) not in candidates:
                    candidates.append((m, ver))
            # Any flash model
            for m, ver in discovered:
                if "flash" in m and (m, ver) not in candidates:
                    candidates.append((m, ver))
            # Any gemini model
            for m, ver in discovered:
                if (m, ver) not in candidates:
                    candidates.append((m, ver))

        # Robust fallbacks across both endpoints
        fallbacks = [
            (preferred_model, "v1beta"),
            (preferred_model, "v1"),
            ("gemini-2.5-flash", "v1beta"),
            ("gemini-2.0-flash", "v1beta"),
            ("gemini-1.5-flash-latest", "v1beta"),
            ("gemini-1.5-flash", "v1"),
            ("gemini-1.5-flash", "v1beta"),
        ]
        for f in fallbacks:
            if f not in candidates:
                candidates.append(f)

        return candidates

    candidate_models = build_candidate_list(target_model, discovered_models)

    # Helper function to call Gemini API for a single base64 payload with multi-model auto-fallback
    def call_gemini_api(b64_audio_data):
        last_error = ""
        max_attempts = len(candidate_models) * 2

        for attempt in range(max_attempts):
            active_model, active_ver = candidate_models[attempt % len(candidate_models)]

            req_payload = {
                "contents": [
                    {
                        "parts": [
                            {
                                "inline_data": {
                                    "mime_type": "audio/mp3",
                                    "data": b64_audio_data
                                }
                            },
                            {
                                "text": prompt
                            }
                        ]
                    }
                ],
                "generationConfig": {
                    "response_mime_type": "application/json",
                    "temperature": 0.1
                }
            }

            url = f"https://generativelanguage.googleapis.com/{active_ver}/models/{active_model}:generateContent"
            req_data = json.dumps(req_payload).encode("utf-8")
            req = urllib.request.Request(
                url,
                data=req_data,
                headers={
                    "Content-Type": "application/json",
                    "x-goog-api-key": api_key,
                },
            )

            try:
                with urllib.request.urlopen(req, timeout=90) as resp:
                    resp_body = resp.read().decode("utf-8")
                    return json.loads(resp_body), active_model
            except urllib.error.HTTPError as e:
                err_body = e.read().decode("utf-8", errors="ignore")
                try:
                    err_data = json.loads(err_body)
                    msg = err_data.get("error", {}).get("message", err_body)
                except Exception:
                    msg = err_body
                last_error = f"Error de Gemini ({e.code}): {msg}"

                # 404: Not found on this model/ver -> advance immediately to next candidate
                if e.code == 404:
                    time.sleep(0.5)
                    continue

                # 503 (High Demand) or 429 (Rate Limit) -> wait and try next candidate
                if e.code in [503, 429]:
                    time.sleep(2.0)
                    continue

                time.sleep(1.0)
                continue
            except Exception as ex:
                last_error = f"Error de conexión con Gemini: {str(ex)}"
                time.sleep(1.5)
                continue

        raise RuntimeError(last_error or "No se obtuvo respuesta de Gemini.")

    # 2. Plan chunks:
    # If audio <= 90s, process directly as 1 chunk.
    # If audio > 90s, chunk into ~75s segments to guarantee ultra-fast response and zero timeouts.
    chunk_list = []
    chunk_size = 75.0
    if total_duration > 90.0:
        num_chunks = int(math.ceil(total_duration / chunk_size))
        for i in range(num_chunks):
            c_start = i * chunk_size
            c_end = min(total_duration, (i + 1) * chunk_size)
            chunk_list.append((i, c_start, c_end))
    else:
        chunk_list.append((0, 0.0, total_duration if total_duration > 0.0 else 0.0))

    temp_chunk_files = []

    def process_chunk(chunk_info):
        chunk_idx, c_start, c_end = chunk_info
        chunk_dur = c_end - c_start if c_end > c_start else 0.0

        # Gentle stagger between concurrent chunk dispatches to avoid burst rate limits
        if chunk_idx > 0:
            time.sleep(0.3 * (chunk_idx % 2))

        chunk_mp3 = os.path.join(tempfile.gettempdir(), f"twik_gemini_{chunk_idx}_{int(time.time()*1000)}_{os.getpid()}.mp3")
        temp_chunk_files.append(chunk_mp3)

        conv_cmd = [
            ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error"
        ]
        if c_start > 0.0:
            conv_cmd.extend(["-ss", f"{c_start:.3f}"])
        if chunk_dur > 0.0:
            conv_cmd.extend(["-t", f"{chunk_dur:.3f}"])
        conv_cmd.extend([
            "-i", temp_wav,
            "-vn",
            "-ac", "1",
            "-ar", "16000",
            "-ab", "128k",
            chunk_mp3
        ])

        subprocess.run(conv_cmd, capture_output=True, creationflags=creation_flags)

        if not os.path.exists(chunk_mp3) or os.path.getsize(chunk_mp3) == 0:
            return chunk_idx, c_start, [], "auto"

        with open(chunk_mp3, "rb") as af:
            b64_data = base64.b64encode(af.read()).decode("utf-8")

        try:
            if os.path.exists(chunk_mp3):
                os.remove(chunk_mp3)
        except Exception:
            pass

        resp_json, _ = call_gemini_api(b64_data)

        candidates = resp_json.get("candidates", [])
        if not candidates:
            return chunk_idx, c_start, [], "auto"

        content_parts = candidates[0].get("content", {}).get("parts", [])
        if not content_parts:
            return chunk_idx, c_start, [], "auto"

        raw_text = content_parts[0].get("text", "").strip()
        
        def parse_gemini_json(text):
            if not text:
                return {}
            t = text.strip()
            if t.startswith("```"):
                t = re.sub(r"^```(?:json)?\s*", "", t)
                t = re.sub(r"\s*```$", "", t)
            
            # Direct parse
            try:
                return json.loads(t)
            except Exception:
                pass

            # Trailing comma cleanup
            try:
                cleaned = re.sub(r",\s*([\]}])", r"\1", t)
                return json.loads(cleaned)
            except Exception:
                pass

            # Control characters & quote fix
            try:
                cleaned = re.sub(r"[\r\n\t]+", " ", t)
                cleaned = re.sub(r",\s*([\]}])", r"\1", cleaned)
                return json.loads(cleaned)
            except Exception:
                pass

            # Robust regex extraction if JSON syntax was broken by streamer quotes
            try:
                phrases_list = []
                matches = re.finditer(r'"start"\s*:\s*([0-9\.]+)\s*,\s*"end"\s*:\s*([0-9\.]+)\s*,\s*"text"\s*:\s*"([^"]*)"', t)
                for m in matches:
                    phrases_list.append({
                        "start": float(m.group(1)),
                        "end": float(m.group(2)),
                        "text": m.group(3),
                        "words": []
                    })
                if phrases_list:
                    return {"phrases": phrases_list, "language": "es"}
            except Exception:
                pass

            return {}

        parsed = parse_gemini_json(raw_text)
        raw_phrases = parsed.get("phrases", [])
        det_lang = parsed.get("language", "auto")

        chunk_phrases = []
        for p in raw_phrases:
            p_text = clean_streamer_words(p.get("text", "").strip())
            if not p_text:
                continue
            p_rel_start = max(0.0, float(p.get("start", 0.0)))
            p_rel_end = max(p_rel_start + 0.3, float(p.get("end", p_rel_start + 1.0)))

            abs_start = round(c_start + p_rel_start, 2)
            abs_end = round(c_start + p_rel_end, 2)

            words_in = p.get("words", [])
            p_tokens = p_text.split()
            if not words_in or len(words_in) != len(p_tokens):
                step = (abs_end - abs_start) / max(1, len(p_tokens))
                words_out = [
                    {
                        "word": tok.upper() if uppercase else tok,
                        "start": round(abs_start + i * step, 2),
                        "end": round(abs_start + (i + 1) * step, 2)
                    }
                    for i, tok in enumerate(p_tokens)
                ]
            else:
                words_out = []
                for w in words_in:
                    w_tok = clean_streamer_words(w.get("word", "").strip())
                    if w_tok:
                        w_rel_start = max(0.0, float(w.get("start", p_rel_start)))
                        w_rel_end = max(w_rel_start, float(w.get("end", p_rel_end)))
                        words_out.append({
                            "word": w_tok.upper() if uppercase else w_tok,
                            "start": round(c_start + w_rel_start, 2),
                            "end": round(c_start + w_rel_end, 2)
                        })

            fixed_text = apply_phrase_context_fixes(p_text.upper() if uppercase else p_text, words_out, uppercase)
            chunk_phrases.append({
                "start": abs_start,
                "end": abs_end,
                "text": fixed_text,
                "words": words_out
            })

        return chunk_idx, c_start, chunk_phrases, det_lang

    try:
        all_chunk_results = []
        max_workers = min(2, len(chunk_list))
        if max_workers > 1:
            with concurrent.futures.ThreadPoolExecutor(max_workers=max_workers) as executor:
                future_to_chunk = {executor.submit(process_chunk, c): c for c in chunk_list}
                for future in concurrent.futures.as_completed(future_to_chunk):
                    all_chunk_results.append(future.result())
        else:
            for c in chunk_list:
                all_chunk_results.append(process_chunk(c))

        all_chunk_results.sort(key=lambda x: x[0])

        combined_phrases = []
        final_detected_lang = "es"

        for _, _, chunk_phrases, det_lang in all_chunk_results:
            if det_lang and det_lang != "auto":
                final_detected_lang = det_lang
            combined_phrases.extend(chunk_phrases)

        # Sort chronologically by start time
        combined_phrases.sort(key=lambda p: (p["start"], p["end"]))

        # Prevent overlap between consecutive phrases
        for i in range(len(combined_phrases) - 1):
            curr_p = combined_phrases[i]
            next_p = combined_phrases[i + 1]
            if curr_p["end"] > next_p["start"]:
                curr_p["end"] = max(curr_p["start"] + 0.3, round(next_p["start"] - 0.05, 2))

        # Re-index
        for idx, p in enumerate(combined_phrases, 1):
            p["index"] = idx

        return combined_phrases, final_detected_lang

    finally:
        for f in temp_chunk_files:
            if os.path.exists(f):
                try:
                    os.remove(f)
                except Exception:
                    pass

def main():
    args = parse_args()

    style_presets = {
        "hormozi": {
            "font_name": "Impact",
            "font_size": 68,
            "primary_color": "#FFFFFF",
            "secondary_color": "#FFFF00", # Yellow
            "outline_color": "#000000",
            "outline_width": 5.0,
            "position_x": 0.50,
            "position_y": 0.80,
            "uppercase": 1,
            "highlight_mode": "text_color",
            "animation": "pop_in"
        },
        "mrbeast": {
            "font_name": "Impact",
            "font_size": 70,
            "primary_color": "#FFFFFF",
            "secondary_color": "#00F0FF", # Cyan
            "outline_color": "#000000",
            "outline_width": 5.5,
            "position_x": 0.50,
            "position_y": 0.80,
            "uppercase": 1,
            "highlight_mode": "text_color",
            "animation": "bounce"
        },
        "purple_badge": {
            "font_name": "Montserrat",
            "font_size": 60,
            "primary_color": "#FFFFFF",
            "secondary_color": "#8B5CF6", # Neon Purple
            "outline_color": "#000000",
            "outline_width": 4.5,
            "position_x": 0.50,
            "position_y": 0.82,
            "uppercase": 0,
            "highlight_mode": "box",
            "animation": "pop_in"
        },
        "kick": {
            "font_name": "Impact",
            "font_size": 68,
            "primary_color": "#FFFFFF",
            "secondary_color": "#53FC18", # Kick Green
            "outline_color": "#000000",
            "outline_width": 5.0,
            "position_x": 0.50,
            "position_y": 0.80,
            "uppercase": 1,
            "highlight_mode": "text_color",
            "animation": "pop_in"
        },
        "twitch": {
            "font_name": "Montserrat",
            "font_size": 64,
            "primary_color": "#FFFFFF",
            "secondary_color": "#9146FF", # Twitch Purple
            "outline_color": "#000000",
            "outline_width": 4.5,
            "position_x": 0.50,
            "position_y": 0.80,
            "uppercase": 1,
            "highlight_mode": "text_color",
            "animation": "pop_in"
        },
        "classic": {
            "font_name": "Plus Jakarta Sans",
            "font_size": 58,
            "primary_color": "#FFFFFF",
            "secondary_color": "#FFFFFF",
            "outline_color": "#000000",
            "outline_width": 4.0,
            "position_x": 0.50,
            "position_y": 0.80,
            "uppercase": 0,
            "highlight_mode": "text_color",
            "animation": "none"
        }
    }

    preset = style_presets.get(args.style, style_presets["hormozi"]).copy()

    # Override preset with explicit user CLI flags whenever provided
    if args.font_name is not None:
        preset["font_name"] = args.font_name
    if args.font_size is not None:
        preset["font_size"] = args.font_size
    if args.primary_color is not None:
        preset["primary_color"] = args.primary_color
    if args.secondary_color is not None:
        preset["secondary_color"] = args.secondary_color
    if args.outline_color is not None:
        preset["outline_color"] = args.outline_color
    if args.outline_width is not None:
        preset["outline_width"] = float(args.outline_width)
    if args.position_x is not None:
        preset["position_x"] = float(args.position_x)
    if args.position_y is not None:
        preset["position_y"] = float(args.position_y)
    if args.uppercase is not None:
        preset["uppercase"] = 1 if args.uppercase else 0
    if args.highlight_mode is not None:
        preset["highlight_mode"] = args.highlight_mode
    if args.animation is not None:
        preset["animation"] = args.animation

    preset["aspect_ratio"] = args.aspect_ratio or "9:16"
    preset["max_lines"] = max(1, min(4, int(args.max_lines or 1)))
    preset["line_wrap_mode"] = (args.line_wrap_mode or "balanced").strip().lower()
    preset["canvas_width"] = args.canvas_width
    preset["canvas_height"] = args.canvas_height

    output_srt = os.path.splitext(args.output_ass)[0] + ".srt"

    # Fast path: If phrases-json is provided, regenerate ASS from edited phrases immediately without model
    if args.phrases_json:
        try:
            raw_phrases = []
            if os.path.isfile(args.phrases_json):
                with open(args.phrases_json, "r", encoding="utf-8") as pf:
                    loaded = json.load(pf)
                    raw_phrases = loaded.get("phrases", loaded) if isinstance(loaded, dict) else loaded
            else:
                loaded = json.loads(args.phrases_json)
                raw_phrases = loaded.get("phrases", loaded) if isinstance(loaded, dict) else loaded

            build_ass_and_srt(raw_phrases, preset, args.output_ass, output_srt)
            res = {
                "success": True,
                "device": "cached",
                "model": args.model,
                "language": args.language,
                "total_phrases": len(raw_phrases),
                "phrases": raw_phrases,
                "ass_path": args.output_ass,
                "srt_path": output_srt
            }
            with open(args.output_json, "w", encoding="utf-8") as outf:
                json.dump(res, outf, ensure_ascii=False, indent=2)
            print(json.dumps(res, ensure_ascii=False))
            return
        except Exception as e:
            res = {"success": False, "error": f"Failed to restyle phrases: {str(e)}"}
            with open(args.output_json, "w", encoding="utf-8") as outf:
                json.dump(res, outf)
            print(json.dumps(res))
            sys.exit(1)

    # Transcription path: Extract audio and run faster-whisper
    if not args.video or not os.path.isfile(args.video):
        res = {"success": False, "error": f"Video no encontrado: {args.video}"}
        with open(args.output_json, "w", encoding="utf-8") as outf:
            json.dump(res, outf)
        print(json.dumps(res))
        sys.exit(1)

    start_sec = max(0.0, float(args.start))
    end_sec = float(args.end)
    if end_sec <= start_sec:
        end_sec = start_sec + 30.0

    fd, temp_wav = tempfile.mkstemp(prefix="twik_whisper_", suffix=".wav")
    os.close(fd)

    ffmpeg_bin = resolve_ffmpeg_bin(args.ffmpeg_bin)
    groq_api_key = (args.groq_api_key or os.environ.get("TWIKHUB_GROQ_API_KEY", "")).strip()
    gemini_api_key = (args.gemini_api_key or os.environ.get("TWIKHUB_GEMINI_API_KEY", "")).strip()

    try:
        extract_audio(args.video, start_sec, end_sec, temp_wav, ffmpeg_bin=ffmpeg_bin)

        if args.model.startswith("groq") or args.model.startswith("whisper-large"):
            phrases, detected_lang = transcribe_with_groq(
                temp_wav,
                args.model,
                groq_api_key,
                args.language,
                args.words_per_phrase,
                preset["uppercase"],
                ffmpeg_bin=ffmpeg_bin,
            )
            device = "cloud (Groq LPU Whisper)"
            model_name = args.model
        elif args.model.startswith("gemini"):
            phrases, detected_lang = transcribe_with_gemini(
                temp_wav,
                args.model,
                gemini_api_key,
                args.language,
                args.words_per_phrase,
                preset["uppercase"],
                ffmpeg_bin=ffmpeg_bin,
            )
            device = "cloud (Google AI Studio)"
            model_name = args.model
        else:
            import gc
            from faster_whisper import WhisperModel
            import ctranslate2

            def get_free_vram_mb():
                try:
                    creation_flags = 0x08000000 if sys.platform == "win32" else 0
                    res = subprocess.run(
                        ["nvidia-smi", "--query-gpu=memory.free", "--format=csv,noheader,nounits"],
                        capture_output=True,
                        text=True,
                        timeout=3,
                        creationflags=creation_flags,
                    )
                    if res.returncode == 0 and res.stdout.strip():
                        first_line = res.stdout.strip().splitlines()[0].strip()
                        return int(float(first_line))
                except Exception:
                    pass
                return None

            def select_whisper_backend(target_model):
                # Minimum free VRAM (MB) required for int8_float16 inference + CUDA workspace
                min_vram_by_model = {
                    "large-v3-turbo": 2000,
                    "medium": 1400,
                    "small": 800,
                    "base": 500,
                    "tiny": 400,
                }
                try:
                    if ctranslate2.get_cuda_device_count() <= 0:
                        return "cpu", "int8"
                    import ctypes
                    ctypes.CDLL("cublas64_12.dll")
                    ctypes.CDLL("cublasLt64_12.dll")
                except Exception:
                    return "cpu", "int8"

                free_vram = get_free_vram_mb()
                required_vram = min_vram_by_model.get(target_model, 1200)
                if free_vram is not None and free_vram < required_vram:
                    return "cpu", "int8"

                try:
                    supported = ctranslate2.get_supported_compute_types("cuda")
                except Exception:
                    supported = set()

                for candidate in ("int8_float16", "int8", "float16"):
                    if candidate in supported:
                        return "cuda", candidate
                return "cuda", "float16"

            streamer_prompt = build_transcription_prompt(args.language)
            lang = args.language if args.language != "auto" else None

            def run_local_whisper(target_model, target_device, target_compute):
                model = None
                try:
                    model = WhisperModel(target_model, device=target_device, compute_type=target_compute)
                    transcribe_kwargs = dict(
                        word_timestamps=True,
                        language=lang,
                        beam_size=5,
                        temperature=0.0,
                        vad_filter=True,
                        vad_parameters=dict(
                            min_silence_duration_ms=400,
                            speech_pad_ms=200,
                            threshold=0.5
                        ),
                        condition_on_previous_text=False,
                        repetition_penalty=1.2,
                    )
                    if streamer_prompt:
                        transcribe_kwargs["initial_prompt"] = streamer_prompt
                    segments, info = model.transcribe(temp_wav, **transcribe_kwargs)
                    collected = []
                    for segment in segments:
                        if segment.words:
                            for w in segment.words:
                                word_text = clean_streamer_words(w.word.strip())
                                if word_text:
                                    collected.append({
                                        "word": word_text.upper() if preset["uppercase"] else word_text,
                                        "start": round(w.start, 2),
                                        "end": round(w.end, 2)
                                    })
                    return collected, (info.language or "es")
                finally:
                    if model is not None:
                        del model
                    gc.collect()

            model_name = args.model if args.model in ["tiny", "base", "small", "medium", "large-v3-turbo"] else "base"
            device, compute_type = select_whisper_backend(model_name)

            try:
                all_words, detected_lang = run_local_whisper(model_name, device, compute_type)
            except Exception:
                if device == "cuda":
                    device = "cpu"
                    compute_type = "int8"
                    all_words, detected_lang = run_local_whisper(model_name, device, compute_type)
                else:
                    raise

            # Group words into punchy phrases
            phrases = []
            target_words = max(1, min(20, args.words_per_phrase))

            curr_words = []
            for w in all_words:
                curr_words.append(w)
                is_break = len(curr_words) >= target_words
                if len(curr_words) > 1 and curr_words[-1]["start"] - curr_words[-2]["end"] > 0.6:
                    is_break = True

                if is_break:
                    p_start = curr_words[0]["start"]
                    p_end = curr_words[-1]["end"]
                    p_text = " ".join([cw["word"] for cw in curr_words])
                    p_text = apply_phrase_context_fixes(p_text, curr_words, preset["uppercase"])
                    if not phrases or phrases[-1]["text"].strip().lower() != p_text.strip().lower():
                        phrases.append({
                            "index": len(phrases) + 1,
                            "start": p_start,
                            "end": max(p_end, p_start + 0.3),
                            "text": p_text,
                            "words": curr_words[:]
                        })
                    curr_words = []

            if curr_words:
                p_start = curr_words[0]["start"]
                p_end = curr_words[-1]["end"]
                p_text = " ".join([cw["word"] for cw in curr_words])
                p_text = apply_phrase_context_fixes(p_text, curr_words, preset["uppercase"])
                if not phrases or phrases[-1]["text"].strip().lower() != p_text.strip().lower():
                    phrases.append({
                        "index": len(phrases) + 1,
                        "start": p_start,
                        "end": max(p_end, p_start + 0.3),
                        "text": p_text,
                        "words": curr_words[:]
                    })

        # Build ASS and SRT files
        build_ass_and_srt(phrases, preset, args.output_ass, output_srt)

        result = {
            "success": True,
            "device": device,
            "model": model_name,
            "language": detected_lang,
            "total_phrases": len(phrases),
            "phrases": phrases,
            "ass_path": args.output_ass,
            "srt_path": output_srt
        }

        with open(args.output_json, "w", encoding="utf-8") as outf:
            json.dump(result, outf, ensure_ascii=False, indent=2)

        print(json.dumps(result, ensure_ascii=False))

    except Exception as e:
        err_msg = str(e)
        res = {"success": False, "error": err_msg}
        try:
            with open(args.output_json, "w", encoding="utf-8") as outf:
                json.dump(res, outf)
        except Exception:
            pass
        print(json.dumps(res))
        sys.exit(1)
    finally:
        if os.path.exists(temp_wav):
            try:
                os.remove(temp_wav)
            except Exception:
                pass

if __name__ == "__main__":
    main()
