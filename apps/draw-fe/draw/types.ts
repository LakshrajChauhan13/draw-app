import { BoundingBox } from "@/utils/hitDetection";
import {
    FillStyle,
    FontFamily,
    Point,
    Shapes,
    StrokeStyle,
    TextAlign,
    ViewportSync,
} from "@repo/common/types";

export type { FillStyle, FontFamily, Point, Shapes, StrokeStyle, TextAlign, ViewportSync };
export type CanvasTheme = "dark" | "light";

export type EraserTrailPoint = { x: number; y: number; time: number };

export interface RoomParticipant {
    userId: string;
    username: string;
    color: string;
}

export interface RemotePresence {
    userId: string;
    username: string;
    color: string;
    x: number | null;
    y: number | null;
    viewport: ViewportSync | null;
    previewShape: Shapes | null;
    selectedIds: string[];
    marqueeBox: BoundingBox | null;
    eraserTrail: EraserTrailPoint[];
}

export interface ShapeStyle {
    strokeColor: string;
    backgroundColor: string;
    fillStyle: FillStyle;
    strokeWidth: number;
    strokeStyle: StrokeStyle;
    opacity: number;
    roundness: number;
    fontSize: number;
    fontFamily: FontFamily;
    textAlign: TextAlign;
}

export const DEFAULT_SHAPE_STYLE: ShapeStyle = {
    strokeColor: "#ffffff",
    backgroundColor: "transparent",
    fillStyle: "solid",
    strokeWidth: 1.5,
    strokeStyle: "solid",
    opacity: 1,
    roundness: 0,
    fontSize: 20,
    fontFamily: "sans",
    textAlign: "left",
};

export interface Viewport {
    offsetX: number;
    offsetY: number;
    scale: number;
}

export interface TextEditRequest {
    shapeId: string | null;
    worldX: number;
    worldY: number;
    screenX: number;
    screenY: number;
    initialText: string;
    fontSize: number;
    fontFamily: FontFamily;
    textAlign: TextAlign;
    color: string;
}

export interface ContextMenuRequest {
    screenX: number;
    screenY: number;
    worldX: number;
    worldY: number;
}

export type HistoryEntry =
    | { type: "add"; shapes: Shapes[] }
    | { type: "delete"; shapes: Shapes[] }
    | { type: "update"; before: Shapes[]; after: Shapes[] }
    | { type: "reorder"; beforeIds: string[]; afterIds: string[] };

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 5;
export const FRAME_THROTTLE_MS = 16;
export const MAX_HISTORY = 50;
export const DEFAULT_FONT_SIZE = 20;
export const MIN_FONT_SIZE = 10;
export const MAX_FONT_SIZE = 200;
export const FONT_STEP = 2;
export const ERASER_TRAIL_LIFETIME_MS = 300;
export const ROTATION_SNAP_RAD = Math.PI / 12; // 15 degrees

const CURSOR_COLORS = [
    "#ef4444",
    "#f97316",
    "#eab308",
    "#22c55e",
    "#06b6d4",
    "#3b82f6",
    "#a855f7",
    "#ec4899",
];

export function normalizeAngle(rad: number): number {
    const twoPi = Math.PI * 2;
    let a = rad % twoPi;
    if (a < 0) a += twoPi;
    if (a < 0.0001 || Math.abs(a - twoPi) < 0.0001) return 0;
    return a;
}

export function getFontFamilyCSS(fontFamily?: FontFamily): string {
    switch (fontFamily) {
        case "hand":
            return '"Comic Sans MS", "Segoe Print", "Bradley Hand", cursive';
        case "mono":
            return "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
        default:
            return "ui-sans-serif, system-ui, -apple-system, sans-serif";
    }
}

export function getColorForUser(userId: string): string {
    let hash = 0;
    for (let i = 0; i < userId.length; i++) {
        hash = (hash * 31 + userId.charCodeAt(i)) | 0;
    }
    return CURSOR_COLORS[Math.abs(hash) % CURSOR_COLORS.length]!;
}

export function resolveThemeColor(color: string | undefined, theme: CanvasTheme): string {
    const base = color ?? "#ffffff";
    const lower = base.toLowerCase();
    if (theme === "light" && (lower === "#ffffff" || lower === "#fff")) {
        return "#111827";
    }
    if (theme === "dark" && (lower === "#000000" || lower === "#000" || lower === "#111827")) {
        return "#ffffff";
    }
    return base;
}