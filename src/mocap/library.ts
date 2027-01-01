export type CharacterCategory = "Sci-Fi" | "Realistic" | "Stylized" | "Hero";

export interface CharacterPreset {
  id: string;
  name: string;
  category: CharacterCategory;
  filename: string;
  /** Relative URL under base public path */
  path: string;
  badge: string;
  description: string;
  accent: string;
  /** Two-letter monogram shown in the avatar circle. */
  avatar: string;
  featured?: boolean;
}

export const CHARACTER_LIBRARY: CharacterPreset[] = [
  {
    id: "xbot",
    name: "Studio Mannequin",
    category: "Stylized",
    filename: "Xbot.glb",
    path: "characters/Xbot.glb",
    badge: "16/16 Rig · Mannequin",
    description: "Plain articulated mannequin. Good for checking joint motion without clothing or texture.",
    accent: "#e8a48f",
    avatar: "SM",
  },
  {
    id: "soldier",
    name: "Tactical Soldier",
    category: "Realistic",
    filename: "Soldier.glb",
    path: "characters/Soldier.glb",
    badge: "16/16 Rig · Combat Spec",
    description: "Realistic operative with detailed camo fatigues, tactical vest, boots, and weighted anatomy.",
    accent: "#f59e0b",
    avatar: "SO",
  },
  {
    id: "michelle",
    name: "Michelle",
    category: "Realistic",
    filename: "Michelle.glb",
    path: "characters/Michelle.glb",
    badge: "16/16 Rig · Streetwear",
    description: "Detailed human character in casual urban streetwear with natural posture and proportions.",
    accent: "#ff5a1f",
    avatar: "MC",
    featured: true,
  },
  {
    id: "hvgirl",
    name: "Voltage Hero",
    category: "Stylized",
    filename: "HVGirl.glb",
    path: "characters/HVGirl.glb",
    badge: "16/16 Rig · Low-poly",
    description: "Low-poly stylized hero with big eyes and simple shapes. A light, fast model.",
    accent: "#a855f7",
    avatar: "VH",
  },
  {
    id: "robot",
    name: "Expressive Droid",
    category: "Sci-Fi",
    filename: "RobotExpressive.glb",
    path: "characters/RobotExpressive.glb",
    badge: "16/16 Rig · Mechanical",
    description: "Small yellow robot with mechanical joints and a big expressive face.",
    accent: "#10b981",
    avatar: "RX",
  },
];

export const DEFAULT_CHARACTER_PRESET = CHARACTER_LIBRARY.find((p) => p.id === "michelle") ?? CHARACTER_LIBRARY[0];
