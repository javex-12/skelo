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
    name: "Xbot Cyber",
    category: "Sci-Fi",
    filename: "Xbot.glb",
    path: "characters/Xbot.glb",
    badge: "16/16 Rig · Mixamo",
    description: "Athletic cybernetic android with precision Mixamo skeletal weights and clean motion response.",
    accent: "#38bdf8",
    avatar: "XB",
    featured: true,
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
    accent: "#f97316",
    avatar: "MC",
    featured: true,
  },
  {
    id: "hvgirl",
    name: "Voltage Hero",
    category: "Stylized",
    filename: "HVGirl.glb",
    path: "characters/HVGirl.glb",
    badge: "16/16 Rig · Superhero",
    description: "High-voltage superhero character with stylized armor, power boots, and heroic stance.",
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
    description: "Animated robotic companion with mechanical joints, antenna, and emotive face display.",
    accent: "#10b981",
    avatar: "RX",
  },
];

export const DEFAULT_CHARACTER_PRESET = CHARACTER_LIBRARY[2];
