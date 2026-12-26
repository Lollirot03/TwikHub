export interface SubtitleWord {
  word: string;
  start: number;
  end: number;
}

export interface SubtitlePhrase {
  index: number;
  start: number;
  end: number;
  text: string;
  words?: SubtitleWord[];
}

export interface SubtitleStyleConfig {
  preset: string;
  fontFamily: string;
  fontSize: number;
  primaryColor: string;
  secondaryColor: string;
  outlineColor: string;
  outlineWidth: number;
  positionX: number; // 0.05 to 0.95
  positionY: number; // 0.05 to 0.95
  alignment: number; // 1=left, 2=center, 3=right
  uppercase: boolean;
  highlightActive: boolean;
  highlightMode: "text_color" | "box";
  animation: "bounce" | "pop_in" | "none";
}

export const PRESET_STYLES: Record<string, SubtitleStyleConfig> = {
  hormozi: {
    preset: "hormozi",
    fontFamily: "Impact",
    fontSize: 68,
    primaryColor: "#FFFFFF",
    secondaryColor: "#FFFF00", // Yellow
    outlineColor: "#000000",
    outlineWidth: 5.0,
    positionX: 0.50,
    positionY: 0.80,
    alignment: 2,
    uppercase: true,
    highlightActive: true,
    highlightMode: "text_color",
    animation: "pop_in",
  },
  mrbeast: {
    preset: "mrbeast",
    fontFamily: "Impact",
    fontSize: 70,
    primaryColor: "#FFFFFF",
    secondaryColor: "#00F0FF", // Cyan
    outlineColor: "#000000",
    outlineWidth: 5.5,
    positionX: 0.50,
    positionY: 0.80,
    alignment: 2,
    uppercase: true,
    highlightActive: true,
    highlightMode: "text_color",
    animation: "bounce",
  },
  purple_badge: {
    preset: "purple_badge",
    fontFamily: "Montserrat",
    fontSize: 60,
    primaryColor: "#FFFFFF",
    secondaryColor: "#8B5CF6", // Neon Purple
    outlineColor: "#000000",
    outlineWidth: 4.5,
    positionX: 0.50,
    positionY: 0.82,
    alignment: 2,
    uppercase: false,
    highlightActive: true,
    highlightMode: "box",
    animation: "pop_in",
  },
  kick: {
    preset: "kick",
    fontFamily: "Impact",
    fontSize: 68,
    primaryColor: "#FFFFFF",
    secondaryColor: "#53FC18", // Kick green
    outlineColor: "#000000",
    outlineWidth: 5.0,
    positionX: 0.50,
    positionY: 0.80,
    alignment: 2,
    uppercase: true,
    highlightActive: true,
    highlightMode: "text_color",
    animation: "pop_in",
  },
  twitch: {
    preset: "twitch",
    fontFamily: "Montserrat",
    fontSize: 64,
    primaryColor: "#FFFFFF",
    secondaryColor: "#9146FF", // Twitch purple
    outlineColor: "#000000",
    outlineWidth: 4.5,
    positionX: 0.50,
    positionY: 0.80,
    alignment: 2,
    uppercase: true,
    highlightActive: true,
    highlightMode: "text_color",
    animation: "pop_in",
  },
  classic: {
    preset: "classic",
    fontFamily: "Plus Jakarta Sans",
    fontSize: 58,
    primaryColor: "#FFFFFF",
    secondaryColor: "#FFFFFF",
    outlineColor: "#000000",
    outlineWidth: 4.0,
    positionX: 0.50,
    positionY: 0.80,
    alignment: 2,
    uppercase: false,
    highlightActive: false,
    highlightMode: "text_color",
    animation: "none",
  },
};
