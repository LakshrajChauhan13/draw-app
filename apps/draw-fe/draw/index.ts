import { ShapeType } from "@/app/component/Canvas";
import {
    BoundingBox,
    isShapeContainedInBox,
    getCombinedBounds,
    getResizeHandleAtPosition,
    getShapeAtPosition,
    getUnrotatedShapeBounds,
    HANDLE_SIZE,
    ResizeHandle,
    ROTATE_HANDLE_OFFSET,
    ROTATE_HANDLE_RADIUS,
    rotatePoint,
    SELECTION_PADDING,
    getCursorForHandle,
    isPointInSelectionBox,
    isPointOnRotationHandle,
} from "@/utils/hitDetection";
import {
    FillStyle,
    FontFamily,
    generateOrderKeyBetween,
    Point,
    Shapes,
    StrokeStyle,
    TextAlign,
    ViewportSync,
} from "@repo/common/types";
import { SendMessage } from "react-use-websocket";

export type { FillStyle, FontFamily, Point, Shapes, StrokeStyle, TextAlign, ViewportSync };
export type CanvasTheme = "dark" | "light";

type EraserTrailPoint = { x: number; y: number; time: number };

export interface RoomParticipant {
    userId: string;
    username: string;
    color: string;
}

interface RemotePresence {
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

type HistoryEntry =
    | { type: "add"; shapes: Shapes[] }
    | { type: "delete"; shapes: Shapes[] }
    | { type: "update"; before: Shapes[]; after: Shapes[] }
    | { type: "reorder"; beforeIds: string[]; afterIds: string[] };

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 5;
const FRAME_THROTTLE_MS = 16; // 60fps pacing without flooding
const MAX_HISTORY = 50;
const DEFAULT_FONT_SIZE = 20;
const MIN_FONT_SIZE = 10;
const MAX_FONT_SIZE = 200;
const FONT_STEP = 2;
const ERASER_TRAIL_LIFETIME_MS = 300;
const ROTATION_SNAP_RAD = Math.PI / 12; // 15 degrees

function normalizeAngle(rad: number): number {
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

export function getColorForUser(userId: string): string {
    let hash = 0;
    for (let i = 0; i < userId.length; i++) {
        hash = (hash * 31 + userId.charCodeAt(i)) | 0;
    }
    return CURSOR_COLORS[Math.abs(hash) % CURSOR_COLORS.length]!;
}

function resolveThemeColor(color: string | undefined, theme: CanvasTheme): string {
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

export class CanvasEngine {
    private canvas: HTMLCanvasElement;
    private ctx: CanvasRenderingContext2D;
    private sendMessage: SendMessage;
    private shapes: Shapes[];
    private tool: ShapeType;
    private isReadOnly: boolean;
    private roomRevision = 0;

    private onZoomChange?: (scale: number) => void;
    private onRequestTextEdit?: (req: TextEditRequest) => void;
    private onToolChange?: (tool: ShapeType) => void;
    private onSelectionChange?: (selected: Shapes[]) => void;
    private onHistoryChange?: (canUndo: boolean, canRedo: boolean) => void;
    private onFollowChange?: (userId: string | null) => void;

    private activeStyle: ShapeStyle = { ...DEFAULT_SHAPE_STYLE };
    private undoStack: HistoryEntry[] = [];
    private redoStack: HistoryEntry[] = [];
    private clipboard: Shapes[] = [];

    // Viewport, theme, grid, live per-user presence & follow mode
    private viewport: Viewport = { offsetX: 0, offsetY: 0, scale: 1 };
    private dpr = 1;
    private theme: CanvasTheme = "dark";
    private showGrid = false;
    private remotePresences: Map<string, RemotePresence> = new Map();
    private followingUserId: string | null = null;
    private lastCursorEmit = 0;
    private lastViewportEmit = 0;
    private lastEraserEmit = 0;

    // Live cursor world position
    private cursorWorldX = 0;
    private cursorWorldY = 0;

    // Interaction state
    private clicked = false;
    private hasMoved = false;
    private action:
        | "none"
        | "panning"
        | "moving"
        | "resizing"
        | "rotating"
        | "drawing"
        | "erasing"
        | "marquee" = "none";
    private startX = 0;
    private startY = 0;
    private lastWorldX = 0;
    private lastWorldY = 0;
    private lastClientX = 0;
    private lastClientY = 0;
    private isSpacePressed = false;

    // Selection, resize, rotate, marquee, freedraw, eraser trail, text state
    private selectedIds: Set<string> = new Set();
    private actionSnapshot: Map<string, Shapes> = new Map();
    private activeHandle: ResizeHandle | null = null;
    private resizeInitialBounds: BoundingBox | null = null;
    private resizeInitialAngle = 0;
    private rotatePivot: Point | null = null;
    private rotateStartPointerAngle = 0;
    private currentRotationDelta = 0;
    private marqueeBox: BoundingBox | null = null;
    private marqueeBaseSelection: Set<string> = new Set();
    private currentFreedrawPoints: Point[] = [];
    private erasingIds: Set<string> = new Set();
    private eraserTrail: EraserTrailPoint[] = [];
    private eraserRafId: number | null = null;
    private editingTextId: string | null = null;

    // Preview & throttling
    private localPreview: Shapes | null = null;
    private lastMoveEmit = 0;
    private lastPreviewEmit = 0;

    constructor(
        canvas: HTMLCanvasElement,
        sendMessage: SendMessage,
        existingShapes: Shapes[],
        initialTool: ShapeType,
        isReadOnly: boolean,
        callbacks?: {
            initialRevision?: number;
            onZoomChange?: (scale: number) => void;
            onRequestTextEdit?: (req: TextEditRequest) => void;
            onToolChange?: (tool: ShapeType) => void;
            onSelectionChange?: (selected: Shapes[]) => void;
            onHistoryChange?: (canUndo: boolean, canRedo: boolean) => void;
            onFollowChange?: (userId: string | null) => void;
        }
    ) {
        const ctx = canvas.getContext("2d");
        if (!ctx) {
            throw new Error("Could not initialize 2D canvas context");
        }

        this.canvas = canvas;
        this.ctx = ctx;
        this.sendMessage = sendMessage;
        this.shapes = existingShapes;
        this.roomRevision = callbacks?.initialRevision ?? 0;
        this.ensureOrderKeys();
        this.sortShapesByOrderKey();

        this.tool = initialTool;
        this.isReadOnly = isReadOnly;
        this.onZoomChange = callbacks?.onZoomChange;
        this.onRequestTextEdit = callbacks?.onRequestTextEdit;
        this.onToolChange = callbacks?.onToolChange;
        this.onSelectionChange = callbacks?.onSelectionChange;
        this.onHistoryChange = callbacks?.onHistoryChange;
        this.onFollowChange = callbacks?.onFollowChange;

        this.handleResize();
        this.attachListeners();
        this.updateCursor();
        this.render();
    }

    // --- PUBLIC API ---

    public getRoomRevision(): number {
        return this.roomRevision;
    }

    // Exact pixel width for inline <textarea> so text never horizontally scrolls/shifts backwards
    public measureTextBoxWidth(text: string, fontSize: number, fontFamily: FontFamily): number {
        const { width } = measureTextBounds(this.ctx, text || "M", fontSize, fontFamily);
        return Math.ceil((width + fontSize * 1.2) * this.viewport.scale);
    }

    // Live keystroke preview broadcast for collaborators
    public emitLiveTextPreview(
        shapeId: string | null,
        rawText: string,
        worldX: number,
        worldY: number,
        fontSize: number,
        fontFamily: FontFamily,
        textAlign: TextAlign
    ) {
        if (this.isReadOnly) return;

        if (!rawText.trim()) {
            if (!shapeId) {
                this.sendMessage(JSON.stringify({ type: "clear-preview" }));
            }
            return;
        }

        const { width, height } = measureTextBounds(this.ctx, rawText, fontSize, fontFamily);

        if (shapeId) {
            const existing = this.shapes.find((s) => s.id === shapeId);
            if (existing && existing.type === "text") {
                const liveCopy: Shapes = {
                    ...existing,
                    text: rawText,
                    fontSize,
                    fontFamily,
                    textAlign,
                    width,
                    height,
                };
                this.sendMessage(
                    JSON.stringify({
                        type: "shape-moving",
                        payload: { shape: liveCopy },
                    })
                );
            }
            return;
        }

        const previewShape: Shapes = {
            id: "preview-text",
            type: "text",
            startX: worldX,
            startY: worldY,
            width,
            height,
            text: rawText,
            fontSize,
            fontFamily,
            textAlign,
            strokeColor: this.activeStyle.strokeColor,
            opacity: this.activeStyle.opacity,
        };

        this.sendMessage(
            JSON.stringify({
                type: "draw-preview",
                payload: { previewShape },
            })
        );
    }

    public handleAck(payload: {
        opId: string;
        roomRevision: number;
        shapeId?: string;
        version?: number;
    }) {
        if (payload.roomRevision > this.roomRevision) {
            this.roomRevision = payload.roomRevision;
        }
        if (payload.shapeId && payload.version !== undefined) {
            const target = this.shapes.find((s) => s.id === payload.shapeId);
            if (target) {
                target.version = payload.version;
            }
        }
    }

    public applySyncState(shapes: Shapes[], roomRevision: number) {
        this.shapes = shapes;
        this.roomRevision = roomRevision;
        this.ensureOrderKeys();
        this.sortShapesByOrderKey();

        const validIds = new Set(this.shapes.map((s) => s.id));
        for (const id of Array.from(this.selectedIds)) {
            if (!validIds.has(id)) this.selectedIds.delete(id);
        }
        this.notifySelectionChange();
        this.render();
    }

    public followUser(userId: string | null) {
        this.followingUserId = userId;
        this.onFollowChange?.(userId);
        if (userId) {
            const target = this.remotePresences.get(userId);
            if (target?.viewport) {
                this.applyFollowedViewport(target.viewport);
            } else if (target && target.x !== null && target.y !== null) {
                this.viewport.offsetX = window.innerWidth / 2 - target.x * this.viewport.scale;
                this.viewport.offsetY = window.innerHeight / 2 - target.y * this.viewport.scale;
                this.render();
            }
        }
    }

    private stopFollowing() {
        if (this.followingUserId !== null) {
            this.followingUserId = null;
            this.onFollowChange?.(null);
        }
    }

    private getOrCreatePresence(userId: string, username?: string): RemotePresence {
        let p = this.remotePresences.get(userId);
        if (!p) {
            p = {
                userId,
                username: username || "Guest",
                color: getColorForUser(userId),
                x: null,
                y: null,
                viewport: null,
                previewShape: null,
                selectedIds: [],
                marqueeBox: null,
                eraserTrail: [],
            };
            this.remotePresences.set(userId, p);
        } else if (username) {
            p.username = username;
        }
        return p;
    }

    private applyFollowedViewport(vp: ViewportSync) {
        const clampedScale = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, vp.scale));
        this.viewport.scale = clampedScale;
        this.viewport.offsetX = window.innerWidth / 2 - vp.centerX * clampedScale;
        this.viewport.offsetY = window.innerHeight / 2 - vp.centerY * clampedScale;
        this.onZoomChange?.(clampedScale);
        this.render();
    }

    public updateRemoteCursor(
        userId: string,
        username: string,
        x: number,
        y: number,
        viewport?: ViewportSync
    ) {
        const presence = this.getOrCreatePresence(userId, username);
        presence.x = x;
        presence.y = y;
        if (viewport) {
            presence.viewport = viewport;
        }

        if (this.followingUserId === userId) {
            if (presence.viewport) {
                this.applyFollowedViewport(presence.viewport);
                return;
            }
            this.viewport.offsetX = window.innerWidth / 2 - x * this.viewport.scale;
            this.viewport.offsetY = window.innerHeight / 2 - y * this.viewport.scale;
        }

        this.render();
    }

    public updateRemotePresence(payload: {
        userId: string;
        username?: string;
        selectedIds?: string[];
        marqueeBox?: BoundingBox | null;
        eraserPoint?: Point | null;
        viewport?: ViewportSync;
    }) {
        const presence = this.getOrCreatePresence(payload.userId, payload.username);

        if (payload.selectedIds !== undefined) {
            presence.selectedIds = payload.selectedIds;
        }
        if (payload.marqueeBox !== undefined) {
            presence.marqueeBox = payload.marqueeBox;
        }
        if (payload.eraserPoint !== undefined && payload.eraserPoint !== null) {
            presence.x = payload.eraserPoint.x;
            presence.y = payload.eraserPoint.y;
            presence.eraserTrail.push({
                x: payload.eraserPoint.x,
                y: payload.eraserPoint.y,
                time: performance.now(),
            });
            this.startEraserTrailLoop();
        }
        if (payload.viewport) {
            presence.viewport = payload.viewport;
            if (this.followingUserId === payload.userId) {
                this.applyFollowedViewport(payload.viewport);
                return;
            }
        }

        this.render();
    }

    public removeRemoteCursor(userId: string) {
        if (this.remotePresences.delete(userId)) {
            if (this.followingUserId === userId) {
                this.stopFollowing();
            }
            this.render();
        }
    }

    public setCollaboratorPreview(shape: Shapes | null, userId: string = "remote") {
        if (shape === null) {
            const existing = this.remotePresences.get(userId);
            if (!existing || existing.previewShape === null) return;
            existing.previewShape = null;
            this.render();
            return;
        }
        const presence = this.getOrCreatePresence(userId);
        presence.previewShape = shape;
        this.render();
    }

    public setTool(tool: ShapeType) {
        this.tool = tool;
        if (tool !== "selection") {
            this.clearSelection();
            this.render();
        }
        this.updateCursor();
    }

    public setReadOnly(isReadOnly: boolean) {
        this.isReadOnly = isReadOnly;
        if (isReadOnly) {
            this.clearSelection();
            this.action = "none";
            this.erasingIds.clear();
            this.eraserTrail = [];
            this.render();
        }
        this.updateCursor();
    }

    public setTheme(theme: CanvasTheme) {
        this.theme = theme;
        this.render();
    }

    public setShowGrid(show: boolean) {
        this.showGrid = show;
        this.render();
    }

    public getShapes(): Shapes[] {
        return this.shapes.map((s) => structuredClone(s));
    }

    public importShapes(imported: Shapes[]) {
        if (this.isReadOnly || imported.length === 0) return;

        const prepared = imported.map((s) => {
            const copy = structuredClone(s);
            copy.orderKey = this.getNextTopOrderKey();
            this.shapes.push(copy);
            return copy;
        });

        this.selectedIds = new Set(prepared.map((s) => s.id));
        this.pushHistory({ type: "add", shapes: prepared.map((s) => structuredClone(s)) });
        for (const shape of prepared) {
            this.sendMessage(
                JSON.stringify({
                    type: "draw",
                    opId: crypto.randomUUID(),
                    payload: { shape },
                })
            );
        }
        this.switchToSelectionTool();
        this.notifySelectionChange();
        this.render();
    }

    public updateStyle(patch: Partial<ShapeStyle>) {
        this.activeStyle = { ...this.activeStyle, ...patch };

        const selected = this.getSelectedShapes();
        if (selected.length === 0 || this.isReadOnly) return;

        const before = selected.map((s) => structuredClone(s));
        for (const s of selected) {
            if (patch.strokeColor !== undefined) s.strokeColor = patch.strokeColor;
            if (patch.backgroundColor !== undefined) s.backgroundColor = patch.backgroundColor;
            if (patch.fillStyle !== undefined) s.fillStyle = patch.fillStyle;
            if (patch.strokeWidth !== undefined) s.strokeWidth = patch.strokeWidth;
            if (patch.strokeStyle !== undefined) s.strokeStyle = patch.strokeStyle;
            if (patch.opacity !== undefined) s.opacity = patch.opacity;
            if (patch.roundness !== undefined) s.roundness = patch.roundness;

            if (s.type === "text") {
                let needsRemeasure = false;
                if (patch.fontSize !== undefined) {
                    s.fontSize = patch.fontSize;
                    needsRemeasure = true;
                }
                if (patch.fontFamily !== undefined) {
                    s.fontFamily = patch.fontFamily;
                    needsRemeasure = true;
                }
                if (patch.textAlign !== undefined) {
                    s.textAlign = patch.textAlign;
                }
                if (needsRemeasure) {
                    const { width, height } = measureTextBounds(
                        this.ctx,
                        s.text,
                        s.fontSize ?? DEFAULT_FONT_SIZE,
                        s.fontFamily ?? "sans"
                    );
                    s.width = width;
                    s.height = height;
                }
            }
        }
        const after = selected.map((s) => structuredClone(s));

        this.pushHistory({ type: "update", before, after });
        this.emitCommittedUpdates(selected);

        this.notifySelectionChange();
        this.render();
    }

    public undo() {
        if (this.isReadOnly || this.undoStack.length === 0) return;
        const entry = this.undoStack.pop()!;
        this.redoStack.push(entry);

        switch (entry.type) {
            case "add": {
                const ids = new Set(entry.shapes.map((s) => s.id));
                this.shapes = this.shapes.filter((s) => !ids.has(s.id));
                ids.forEach((id) => {
                    this.selectedIds.delete(id);
                    this.sendMessage(
                        JSON.stringify({
                            type: "delete-shape",
                            opId: crypto.randomUUID(),
                            payload: { shapeId: id },
                        })
                    );
                });
                break;
            }
            case "delete": {
                for (const s of entry.shapes) {
                    const restored = structuredClone(s);
                    this.shapes.push(restored);
                    this.sendMessage(
                        JSON.stringify({
                            type: "draw",
                            opId: crypto.randomUUID(),
                            payload: { shape: restored },
                        })
                    );
                }
                this.sortShapesByOrderKey();
                break;
            }
            case "update": {
                const restoredShapes: Shapes[] = [];
                for (const prev of entry.before) {
                    const idx = this.shapes.findIndex((s) => s.id === prev.id);
                    if (idx !== -1) {
                        const restored = structuredClone(prev);
                        restored.version = this.shapes[idx]!.version;
                        this.shapes[idx] = restored;
                        restoredShapes.push(restored);
                    }
                }
                this.emitCommittedUpdates(restoredShapes);
                break;
            }
            case "reorder": {
                this.applyIdOrder(entry.beforeIds);
                this.reassignAndSyncOrderKeys();
                break;
            }
        }

        this.notifyHistoryChange();
        this.notifySelectionChange();
        this.render();
    }

    public redo() {
        if (this.isReadOnly || this.redoStack.length === 0) return;
        const entry = this.redoStack.pop()!;
        this.undoStack.push(entry);

        switch (entry.type) {
            case "add": {
                for (const s of entry.shapes) {
                    const restored = structuredClone(s);
                    this.shapes.push(restored);
                    this.sendMessage(
                        JSON.stringify({
                            type: "draw",
                            opId: crypto.randomUUID(),
                            payload: { shape: restored },
                        })
                    );
                }
                this.sortShapesByOrderKey();
                break;
            }
            case "delete": {
                const ids = new Set(entry.shapes.map((s) => s.id));
                this.shapes = this.shapes.filter((s) => !ids.has(s.id));
                ids.forEach((id) => {
                    this.selectedIds.delete(id);
                    this.sendMessage(
                        JSON.stringify({
                            type: "delete-shape",
                            opId: crypto.randomUUID(),
                            payload: { shapeId: id },
                        })
                    );
                });
                break;
            }
            case "update": {
                const restoredShapes: Shapes[] = [];
                for (const next of entry.after) {
                    const idx = this.shapes.findIndex((s) => s.id === next.id);
                    if (idx !== -1) {
                        const restored = structuredClone(next);
                        restored.version = this.shapes[idx]!.version;
                        this.shapes[idx] = restored;
                        restoredShapes.push(restored);
                    }
                }
                this.emitCommittedUpdates(restoredShapes);
                break;
            }
            case "reorder": {
                this.applyIdOrder(entry.afterIds);
                this.reassignAndSyncOrderKeys();
                break;
            }
        }

        this.notifyHistoryChange();
        this.notifySelectionChange();
        this.render();
    }

    public duplicateSelected() {
        if (this.isReadOnly) return;
        const selected = this.getSelectedShapes();
        if (selected.length === 0) return;

        const clones = selected.map((s) => {
            const copy = structuredClone(s);
            copy.id = crypto.randomUUID();
            copy.version = undefined;
            copy.orderKey = this.getNextTopOrderKey();
            translateShape(copy, 20, 20);
            this.shapes.push(copy);
            return copy;
        });

        this.selectedIds = new Set(clones.map((c) => c.id));
        this.pushHistory({ type: "add", shapes: clones.map((c) => structuredClone(c)) });

        for (const c of clones) {
            this.sendMessage(
                JSON.stringify({
                    type: "draw",
                    opId: crypto.randomUUID(),
                    payload: { shape: c },
                })
            );
        }

        this.notifySelectionChange();
        this.render();
    }

    public deleteSelected() {
        if (this.isReadOnly || this.selectedIds.size === 0) return;
        const toDelete = this.getSelectedShapes().map((s) => structuredClone(s));
        const idsToDelete = toDelete.map((s) => s.id);

        this.shapes = this.shapes.filter((s) => !this.selectedIds.has(s.id));
        this.clearSelection();
        this.pushHistory({ type: "delete", shapes: toDelete });
        this.render();

        for (const shapeId of idsToDelete) {
            this.sendMessage(
                JSON.stringify({
                    type: "delete-shape",
                    opId: crypto.randomUUID(),
                    payload: { shapeId },
                })
            );
        }
    }

    public bringToFront() {
        if (this.isReadOnly || this.selectedIds.size === 0) return;
        this.ensureOrderKeys();
        const beforeIds = this.shapes.map((s) => s.id);
        const unselected = this.shapes.filter((s) => !this.selectedIds.has(s.id));
        const selected = this.shapes.filter((s) => this.selectedIds.has(s.id));

        let prevKey =
            unselected.length > 0 ? unselected[unselected.length - 1]!.orderKey ?? null : null;
        for (const s of selected) {
            s.orderKey = generateOrderKeyBetween(prevKey, null);
            prevKey = s.orderKey;
            this.emitReorder(s);
        }

        this.shapes = [...unselected, ...selected];
        this.recordReorder(beforeIds);
    }

    public sendToBack() {
        if (this.isReadOnly || this.selectedIds.size === 0) return;
        this.ensureOrderKeys();
        const beforeIds = this.shapes.map((s) => s.id);
        const selected = this.shapes.filter((s) => this.selectedIds.has(s.id));
        const unselected = this.shapes.filter((s) => !this.selectedIds.has(s.id));

        const nextKey = unselected.length > 0 ? unselected[0]!.orderKey ?? null : null;
        let prevKey: string | null = null;
        for (const s of selected) {
            s.orderKey = generateOrderKeyBetween(prevKey, nextKey);
            prevKey = s.orderKey;
            this.emitReorder(s);
        }

        this.shapes = [...selected, ...unselected];
        this.recordReorder(beforeIds);
    }

    public bringForward() {
        if (this.isReadOnly || this.selectedIds.size === 0) return;
        this.ensureOrderKeys();
        const beforeIds = this.shapes.map((s) => s.id);
        const moved: Shapes[] = [];

        for (let i = this.shapes.length - 2; i >= 0; i--) {
            if (
                this.selectedIds.has(this.shapes[i]!.id) &&
                !this.selectedIds.has(this.shapes[i + 1]!.id)
            ) {
                [this.shapes[i], this.shapes[i + 1]] = [this.shapes[i + 1]!, this.shapes[i]!];
                moved.push(this.shapes[i + 1]!);
            }
        }

        for (const s of moved) {
            const idx = this.shapes.indexOf(s);
            const prevKey = idx > 0 ? this.shapes[idx - 1]!.orderKey ?? null : null;
            const nextKey =
                idx < this.shapes.length - 1 ? this.shapes[idx + 1]!.orderKey ?? null : null;
            s.orderKey = generateOrderKeyBetween(prevKey, nextKey);
            this.emitReorder(s);
        }

        this.recordReorder(beforeIds);
    }

    public sendBackward() {
        if (this.isReadOnly || this.selectedIds.size === 0) return;
        this.ensureOrderKeys();
        const beforeIds = this.shapes.map((s) => s.id);
        const moved: Shapes[] = [];

        for (let i = 1; i < this.shapes.length; i++) {
            if (
                this.selectedIds.has(this.shapes[i]!.id) &&
                !this.selectedIds.has(this.shapes[i - 1]!.id)
            ) {
                [this.shapes[i], this.shapes[i - 1]] = [this.shapes[i - 1]!, this.shapes[i]!];
                moved.push(this.shapes[i - 1]!);
            }
        }

        for (const s of moved) {
            const idx = this.shapes.indexOf(s);
            const prevKey = idx > 0 ? this.shapes[idx - 1]!.orderKey ?? null : null;
            const nextKey =
                idx < this.shapes.length - 1 ? this.shapes[idx + 1]!.orderKey ?? null : null;
            s.orderKey = generateOrderKeyBetween(prevKey, nextKey);
            this.emitReorder(s);
        }

        this.recordReorder(beforeIds);
    }

    public commitTextEdit(
        shapeId: string | null,
        rawText: string,
        worldX: number,
        worldY: number,
        fontSize: number,
        fontFamily: FontFamily = "sans",
        textAlign: TextAlign = "left"
    ) {
        this.editingTextId = null;
        this.sendMessage(JSON.stringify({ type: "clear-preview" }));
        const trimmed = rawText.trimEnd();

        if (shapeId) {
            const idx = this.shapes.findIndex((s) => s.id === shapeId);
            if (idx === -1) {
                this.render();
                return;
            }

            if (!trimmed.trim()) {
                const removed = structuredClone(this.shapes[idx]!);
                this.shapes.splice(idx, 1);
                this.selectedIds.delete(shapeId);
                this.pushHistory({ type: "delete", shapes: [removed] });
                this.notifySelectionChange();
                this.render();
                this.sendMessage(
                    JSON.stringify({
                        type: "delete-shape",
                        opId: crypto.randomUUID(),
                        payload: { shapeId },
                    })
                );
                return;
            }

            const existing = this.shapes[idx]!;
            if (existing.type === "text") {
                const before = structuredClone(existing);
                const { width, height } = measureTextBounds(
                    this.ctx,
                    trimmed,
                    fontSize,
                    fontFamily
                );
                existing.text = trimmed;
                existing.fontSize = fontSize;
                existing.fontFamily = fontFamily;
                existing.textAlign = textAlign;
                existing.width = width;
                existing.height = height;
                this.pushHistory({
                    type: "update",
                    before: [before],
                    after: [structuredClone(existing)],
                });
                this.render();
                this.emitCommittedUpdates([existing]);
            }
            return;
        }

        if (!trimmed.trim()) {
            this.render();
            return;
        }

        const { width, height } = measureTextBounds(this.ctx, trimmed, fontSize, fontFamily);
        const newShape: Shapes = {
            id: crypto.randomUUID(),
            type: "text",
            startX: worldX,
            startY: worldY,
            width,
            height,
            text: trimmed,
            fontSize,
            fontFamily,
            textAlign,
            orderKey: this.getNextTopOrderKey(),
            strokeColor: this.activeStyle.strokeColor,
            opacity: this.activeStyle.opacity,
        };

        this.shapes.push(newShape);
        this.pushHistory({ type: "add", shapes: [structuredClone(newShape)] });
        this.render();
        this.sendMessage(
            JSON.stringify({
                type: "draw",
                opId: crypto.randomUUID(),
                payload: { shape: newShape },
            })
        );
    }

    public addRemoteShape(shape: Shapes, roomRevision?: number) {
        if (roomRevision !== undefined && roomRevision > this.roomRevision) {
            this.roomRevision = roomRevision;
        }
        const existingIdx = this.shapes.findIndex((s) => s.id === shape.id);
        if (existingIdx !== -1) {
            this.shapes[existingIdx] = shape;
        } else {
            this.shapes.push(shape);
        }
        this.sortShapesByOrderKey();
        this.render();
    }

    public updateRemoteShape(updatedShape: Shapes, roomRevision?: number) {
        if (roomRevision !== undefined && roomRevision > this.roomRevision) {
            this.roomRevision = roomRevision;
        }
        const idx = this.shapes.findIndex((s) => s.id === updatedShape.id);
        if (idx !== -1) {
            this.shapes[idx] = updatedShape;
            if (updatedShape.orderKey) {
                this.sortShapesByOrderKey();
            }
            if (this.selectedIds.has(updatedShape.id)) {
                this.onSelectionChange?.(this.getSelectedShapes().map((s) => ({ ...s })));
            }
            this.render();
        }
    }

    public updateRemoteShapes(updatedShapes: Shapes[], roomRevision?: number) {
        if (roomRevision !== undefined && roomRevision > this.roomRevision) {
            this.roomRevision = roomRevision;
        }

        let orderChanged = false;
        let selectionAffected = false;
        const byId = new Map(updatedShapes.map((s) => [s.id, s]));

        for (let i = 0; i < this.shapes.length; i++) {
            const next = byId.get(this.shapes[i]!.id);
            if (next) {
                this.shapes[i] = next;
                if (next.orderKey) orderChanged = true;
                if (this.selectedIds.has(next.id)) selectionAffected = true;
            }
        }

        if (orderChanged) this.sortShapesByOrderKey();
        if (selectionAffected) {
            this.onSelectionChange?.(this.getSelectedShapes().map((s) => ({ ...s })));
        }
        this.render();
    }

    public reorderRemoteShape(
        shapeId: string,
        orderKey: string,
        version?: number,
        roomRevision?: number
    ) {
        if (roomRevision !== undefined && roomRevision > this.roomRevision) {
            this.roomRevision = roomRevision;
        }
        const target = this.shapes.find((s) => s.id === shapeId);
        if (!target) return;
        target.orderKey = orderKey;
        if (version !== undefined) target.version = version;
        this.sortShapesByOrderKey();
        this.render();
    }

    public deleteRemoteShape(shapeId: string, roomRevision?: number) {
        if (roomRevision !== undefined && roomRevision > this.roomRevision) {
            this.roomRevision = roomRevision;
        }
        const idx = this.shapes.findIndex((s) => s.id === shapeId);
        if (idx !== -1) {
            this.shapes.splice(idx, 1);
            if (this.selectedIds.delete(shapeId)) {
                this.notifySelectionChange();
            }
            this.render();
        }
    }

    public clearRemoteCanvas(roomRevision?: number) {
        if (roomRevision !== undefined && roomRevision > this.roomRevision) {
            this.roomRevision = roomRevision;
        }
        this.shapes = [];
        this.clearSelection();
        this.render();
    }

    public zoomIn() {
        this.stopFollowing();
        this.zoomAtPoint(window.innerWidth / 2, window.innerHeight / 2, this.viewport.scale * 1.15);
    }

    public zoomOut() {
        this.stopFollowing();
        this.zoomAtPoint(window.innerWidth / 2, window.innerHeight / 2, this.viewport.scale / 1.15);
    }

    public resetZoom() {
        this.stopFollowing();
        this.zoomAtPoint(window.innerWidth / 2, window.innerHeight / 2, 1);
    }

    public destroy() {
        this.canvas.removeEventListener("pointerdown", this.onPointerDown);
        this.canvas.removeEventListener("dblclick", this.onDoubleClick);
        window.removeEventListener("pointermove", this.onPointerMove);
        window.removeEventListener("pointerup", this.onPointerUp);
        window.removeEventListener("pointercancel", this.onPointerUp);
        this.canvas.removeEventListener("wheel", this.onWheel);
        window.removeEventListener("keydown", this.onKeyDown);
        window.removeEventListener("keyup", this.onKeyUp);
        window.removeEventListener("resize", this.handleResize);
        if (this.eraserRafId !== null) {
            cancelAnimationFrame(this.eraserRafId);
        }
    }

    // --- PRESENCE, HISTORY, ORDER KEY & SELECTION HELPERS ---

    private getViewportSync(): ViewportSync {
        return {
            centerX: (window.innerWidth / 2 - this.viewport.offsetX) / this.viewport.scale,
            centerY: (window.innerHeight / 2 - this.viewport.offsetY) / this.viewport.scale,
            scale: this.viewport.scale,
        };
    }

    private emitPresence(payload: {
        selectedIds?: string[];
        marqueeBox?: BoundingBox | null;
        eraserPoint?: Point | null;
        viewport?: ViewportSync;
    }) {
        this.sendMessage(
            JSON.stringify({
                type: "presence-update",
                payload,
            })
        );
    }

    private emitThrottledViewport() {
        const now = Date.now();
        if (now - this.lastViewportEmit >= FRAME_THROTTLE_MS) {
            this.lastViewportEmit = now;
            this.emitPresence({ viewport: this.getViewportSync() });
        }
    }

    private emitCommittedUpdates(shapes: Shapes[]) {
        if (shapes.length === 1) {
            this.sendMessage(
                JSON.stringify({
                    type: "update-shape",
                    opId: crypto.randomUUID(),
                    payload: { shape: shapes[0] },
                })
            );
        } else if (shapes.length > 1) {
            this.sendMessage(
                JSON.stringify({
                    type: "update-shapes",
                    opId: crypto.randomUUID(),
                    payload: { shapes },
                })
            );
        }
    }

    private ensureOrderKeys() {
        let prevKey: string | null = null;
        for (const s of this.shapes) {
            if (!s.orderKey || (prevKey && s.orderKey <= prevKey)) {
                s.orderKey = generateOrderKeyBetween(prevKey, null);
            }
            prevKey = s.orderKey;
        }
    }

    private sortShapesByOrderKey() {
        this.shapes.sort((a, b) => {
            const ka = a.orderKey ?? "";
            const kb = b.orderKey ?? "";
            return ka < kb ? -1 : ka > kb ? 1 : 0;
        });
    }

    private getNextTopOrderKey(): string {
        const last = this.shapes[this.shapes.length - 1];
        return generateOrderKeyBetween(last?.orderKey ?? null, null);
    }

    private emitReorder(shape: Shapes) {
        if (!shape.orderKey) return;
        this.sendMessage(
            JSON.stringify({
                type: "reorder-shape",
                opId: crypto.randomUUID(),
                payload: {
                    shapeId: shape.id,
                    orderKey: shape.orderKey,
                    expectedVersion: shape.version,
                },
            })
        );
    }

    private reassignAndSyncOrderKeys() {
        let prevKey: string | null = null;
        for (const s of this.shapes) {
            const nextKey = generateOrderKeyBetween(prevKey, null);
            if (s.orderKey !== nextKey) {
                s.orderKey = nextKey;
                this.emitReorder(s);
            }
            prevKey = nextKey;
        }
    }

    private pushHistory(entry: HistoryEntry) {
        this.undoStack.push(entry);
        if (this.undoStack.length > MAX_HISTORY) {
            this.undoStack.shift();
        }
        this.redoStack = [];
        this.notifyHistoryChange();
    }

    private notifyHistoryChange() {
        this.onHistoryChange?.(this.undoStack.length > 0, this.redoStack.length > 0);
    }

    private notifySelectionChange() {
        const selected = this.getSelectedShapes();
        this.onSelectionChange?.(selected.map((s) => ({ ...s })));
        this.emitPresence({ selectedIds: selected.map((s) => s.id) });
    }

    private clearSelection() {
        if (this.selectedIds.size > 0) {
            this.selectedIds.clear();
            this.notifySelectionChange();
        }
    }

    private recordReorder(beforeIds: string[]) {
        const afterIds = this.shapes.map((s) => s.id);
        const changed = beforeIds.some((id, idx) => id !== afterIds[idx]);
        if (changed) {
            this.pushHistory({ type: "reorder", beforeIds, afterIds });
            this.render();
        }
    }

    private applyIdOrder(orderIds: string[]) {
        const byId = new Map(this.shapes.map((s) => [s.id, s]));
        const ordered: Shapes[] = [];
        for (const id of orderIds) {
            const shape = byId.get(id);
            if (shape) {
                ordered.push(shape);
                byId.delete(id);
            }
        }
        for (const leftover of byId.values()) {
            ordered.push(leftover);
        }
        this.shapes = ordered;
    }

    // --- COORDINATE CONVERSION ---

    private screenToWorld(clientX: number, clientY: number) {
        const rect = this.canvas.getBoundingClientRect();
        const screenX = clientX - rect.left;
        const screenY = clientY - rect.top;
        return {
            x: (screenX - this.viewport.offsetX) / this.viewport.scale,
            y: (screenY - this.viewport.offsetY) / this.viewport.scale,
        };
    }

    private worldToScreen(worldX: number, worldY: number) {
        const rect = this.canvas.getBoundingClientRect();
        return {
            x: worldX * this.viewport.scale + this.viewport.offsetX + rect.left,
            y: worldY * this.viewport.scale + this.viewport.offsetY + rect.top,
        };
    }

    private zoomAtPoint(screenX: number, screenY: number, targetScale: number) {
        const newScale = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, targetScale));
        const worldX = (screenX - this.viewport.offsetX) / this.viewport.scale;
        const worldY = (screenY - this.viewport.offsetY) / this.viewport.scale;

        this.viewport.scale = newScale;
        this.viewport.offsetX = screenX - worldX * newScale;
        this.viewport.offsetY = screenY - worldY * newScale;

        this.onZoomChange?.(newScale);
        this.emitThrottledViewport();
        this.render();
    }

    private getSelectedShapes(): Shapes[] {
        if (this.selectedIds.size === 0) return [];
        return this.shapes.filter((s) => this.selectedIds.has(s.id));
    }

    // --- EVENT LISTENERS ---

    private attachListeners() {
        this.canvas.addEventListener("pointerdown", this.onPointerDown);
        this.canvas.addEventListener("dblclick", this.onDoubleClick);
        window.addEventListener("pointermove", this.onPointerMove);
        window.addEventListener("pointerup", this.onPointerUp);
        window.addEventListener("pointercancel", this.onPointerUp);
        this.canvas.addEventListener("wheel", this.onWheel, { passive: false });
        window.addEventListener("keydown", this.onKeyDown);
        window.addEventListener("keyup", this.onKeyUp);
        window.addEventListener("resize", this.handleResize);
    }

    private handleResize = () => {
        this.dpr = window.devicePixelRatio || 1;
        this.canvas.width = Math.floor(window.innerWidth * this.dpr);
        this.canvas.height = Math.floor(window.innerHeight * this.dpr);
        this.render();
    };

    private onWheel = (e: WheelEvent) => {
        e.preventDefault();
        this.stopFollowing();

        if (e.ctrlKey || e.metaKey) {
            const rect = this.canvas.getBoundingClientRect();
            const mouseX = e.clientX - rect.left;
            const mouseY = e.clientY - rect.top;
            const zoomFactor = e.deltaY < 0 ? 1.08 : 0.92;
            this.zoomAtPoint(mouseX, mouseY, this.viewport.scale * zoomFactor);
        } else {
            this.viewport.offsetX -= e.deltaX;
            this.viewport.offsetY -= e.deltaY;
            this.emitThrottledViewport();
            this.render();
        }
    };

    private switchToSelectionTool() {
        if (this.tool !== "selection") {
            this.tool = "selection";
            this.onToolChange?.("selection");
            this.updateCursor();
        }
    }

    private cancelCurrentAction() {
        if (this.action === "drawing") {
            this.localPreview = null;
            this.currentFreedrawPoints = [];
            this.sendMessage(JSON.stringify({ type: "clear-preview" }));
        } else if (this.action === "erasing") {
            this.erasingIds.clear();
            this.eraserTrail = [];
        } else if (
            this.action === "moving" ||
            this.action === "resizing" ||
            this.action === "rotating"
        ) {
            const restored: Shapes[] = [];
            for (const [id, snapshot] of this.actionSnapshot.entries()) {
                const idx = this.shapes.findIndex((s) => s.id === id);
                if (idx !== -1) {
                    this.shapes[idx] = snapshot;
                    restored.push(snapshot);
                }
            }
            if (restored.length === 1) {
                this.sendMessage(
                    JSON.stringify({ type: "shape-moving", payload: { shape: restored[0] } })
                );
            } else if (restored.length > 1) {
                this.sendMessage(
                    JSON.stringify({ type: "shapes-moving", payload: { shapes: restored } })
                );
            }
            this.actionSnapshot.clear();
            this.activeHandle = null;
            this.resizeInitialBounds = null;
            this.resizeInitialAngle = 0;
            this.rotatePivot = null;
            this.currentRotationDelta = 0;
        } else if (this.action === "marquee") {
            this.marqueeBox = null;
            this.marqueeBaseSelection.clear();
            this.emitPresence({ marqueeBox: null });
        }

        this.clicked = false;
        this.hasMoved = false;
        this.action = "none";
        this.switchToSelectionTool();
        this.notifySelectionChange();
        this.render();
    }

    private refreshDrawingPreviewWithModifiers(shiftKey: boolean, altKey: boolean) {
        if (this.action !== "drawing" || this.tool === "freedraw") return;
        const preview = this.buildShape(
            "preview",
            this.cursorWorldX,
            this.cursorWorldY,
            shiftKey,
            altKey
        );
        if (!preview) return;
        this.localPreview = preview;
        this.render();
        this.emitThrottledPreview(preview);
    }

    private applyInteractiveRotation(worldX: number, worldY: number, shiftKey: boolean) {
        if (!this.rotatePivot || this.selectedIds.size === 0) return;

        const currentPointerAngle = Math.atan2(
            worldY - this.rotatePivot.y,
            worldX - this.rotatePivot.x
        );
        let delta = currentPointerAngle - this.rotateStartPointerAngle;

        if (shiftKey) {
            if (this.selectedIds.size === 1) {
                const onlyId = Array.from(this.selectedIds)[0]!;
                const orig = this.actionSnapshot.get(onlyId);
                const origAngle = orig?.angle ?? 0;
                const snapped = Math.round((origAngle + delta) / ROTATION_SNAP_RAD) * ROTATION_SNAP_RAD;
                delta = snapped - origAngle;
            } else {
                delta = Math.round(delta / ROTATION_SNAP_RAD) * ROTATION_SNAP_RAD;
            }
        }

        this.hasMoved = true;
        this.currentRotationDelta = delta;

        const rotatedShapes: Shapes[] = [];
        for (const id of this.selectedIds) {
            const orig = this.actionSnapshot.get(id);
            if (!orig) continue;
            const idx = this.shapes.findIndex((s) => s.id === id);
            if (idx === -1) continue;
            const rotated = rotateShapeAroundPivot(orig, this.rotatePivot, delta);
            this.shapes[idx] = rotated;
            rotatedShapes.push(rotated);
        }

        this.render();
        this.emitThrottledMoves(rotatedShapes);
    }

    private onKeyDown = (e: KeyboardEvent) => {
        if (
            e.target instanceof HTMLInputElement ||
            e.target instanceof HTMLTextAreaElement
        ) {
            return;
        }

        if ((e.key === "Shift" || e.key === "Alt") && this.action === "drawing") {
            if (e.key === "Alt") e.preventDefault();
            this.refreshDrawingPreviewWithModifiers(e.shiftKey, e.altKey);
            return;
        }

        if (e.key === "Shift" && this.action === "rotating") {
            this.applyInteractiveRotation(this.cursorWorldX, this.cursorWorldY, true);
            return;
        }

        const mod = e.ctrlKey || e.metaKey;

        if (e.code === "Space" && !this.isSpacePressed) {
            e.preventDefault();
            this.isSpacePressed = true;
            this.updateCursor();
            return;
        }

        if (e.key === "Escape") {
            e.preventDefault();
            this.stopFollowing();
            if (this.action !== "none") {
                this.cancelCurrentAction();
            } else {
                this.clearSelection();
                this.switchToSelectionTool();
                this.render();
            }
            return;
        }

        if (mod && !this.isReadOnly) {
            const lower = e.key.toLowerCase();
            if (lower === "z" && !e.shiftKey) {
                e.preventDefault();
                this.undo();
                return;
            }
            if ((lower === "z" && e.shiftKey) || lower === "y") {
                e.preventDefault();
                this.redo();
                return;
            }
            if (lower === "c" && this.selectedIds.size > 0) {
                e.preventDefault();
                this.clipboard = this.getSelectedShapes().map((s) => structuredClone(s));
                return;
            }
            if (lower === "v" && this.clipboard.length > 0) {
                e.preventDefault();
                const bounds = getCombinedBounds(this.clipboard);
                let dx = 20;
                let dy = 20;
                if (bounds) {
                    const centerX = (bounds.minX + bounds.maxX) / 2;
                    const centerY = (bounds.minY + bounds.maxY) / 2;
                    dx = this.cursorWorldX - centerX;
                    dy = this.cursorWorldY - centerY;
                }

                const pasted = this.clipboard.map((s) => {
                    const copy = structuredClone(s);
                    copy.id = crypto.randomUUID();
                    copy.version = undefined;
                    copy.orderKey = this.getNextTopOrderKey();
                    translateShape(copy, dx, dy);
                    this.shapes.push(copy);
                    return copy;
                });

                this.selectedIds = new Set(pasted.map((p) => p.id));
                this.pushHistory({ type: "add", shapes: pasted.map((p) => structuredClone(p)) });
                for (const p of pasted) {
                    this.sendMessage(
                        JSON.stringify({
                            type: "draw",
                            opId: crypto.randomUUID(),
                            payload: { shape: p },
                        })
                    );
                }
                this.switchToSelectionTool();
                this.notifySelectionChange();
                this.render();
                return;
            }
            if (lower === "d" && this.selectedIds.size > 0) {
                e.preventDefault();
                this.duplicateSelected();
                return;
            }
            if (lower === "a") {
                e.preventDefault();
                this.switchToSelectionTool();
                this.selectedIds = new Set(this.shapes.map((s) => s.id));
                this.notifySelectionChange();
                this.render();
                return;
            }
            if (e.key === "0") {
                e.preventDefault();
                this.resetZoom();
                return;
            }
        }

        if (mod && e.shiftKey && !this.isReadOnly && this.selectedIds.size > 0) {
            const isIncrease =
                e.key === "+" || e.key === "=" || e.code === "Equal" || e.code === "NumpadAdd";
            const isDecrease =
                e.key === "-" || e.key === "_" || e.code === "Minus" || e.code === "NumpadSubtract";

            if (isIncrease || isDecrease) {
                const selectedTexts = this.getSelectedShapes().filter(
                    (s): s is Extract<Shapes, { type: "text" }> => s.type === "text"
                );
                if (selectedTexts.length > 0) {
                    e.preventDefault();
                    const before = selectedTexts.map((t) => structuredClone(t));
                    const delta = isIncrease ? FONT_STEP : -FONT_STEP;

                    for (const textShape of selectedTexts) {
                        const nextSize = Math.max(
                            MIN_FONT_SIZE,
                            Math.min(
                                MAX_FONT_SIZE,
                                (textShape.fontSize ?? DEFAULT_FONT_SIZE) + delta
                            )
                        );
                        textShape.fontSize = nextSize;
                        const { width, height } = measureTextBounds(
                            this.ctx,
                            textShape.text,
                            nextSize,
                            textShape.fontFamily ?? "sans"
                        );
                        textShape.width = width;
                        textShape.height = height;
                    }
                    this.emitCommittedUpdates(selectedTexts);
                    this.pushHistory({
                        type: "update",
                        before,
                        after: selectedTexts.map((t) => structuredClone(t)),
                    });
                    this.render();
                    return;
                }
            }
        }

        if (
            !this.isReadOnly &&
            this.selectedIds.size > 0 &&
            (e.key === "ArrowUp" ||
                e.key === "ArrowDown" ||
                e.key === "ArrowLeft" ||
                e.key === "ArrowRight")
        ) {
            e.preventDefault();
            const step = e.shiftKey ? 10 : 1;
            const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
            const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;

            const selected = this.getSelectedShapes();
            const before = selected.map((s) => structuredClone(s));
            for (const s of selected) {
                translateShape(s, dx, dy);
            }
            this.emitCommittedUpdates(selected);
            this.pushHistory({
                type: "update",
                before,
                after: selected.map((s) => structuredClone(s)),
            });
            this.render();
            return;
        }

        if (
            (e.key === "Delete" || e.key === "Backspace") &&
            this.selectedIds.size > 0 &&
            !this.isReadOnly
        ) {
            e.preventDefault();
            this.deleteSelected();
        }
    };

    private onKeyUp = (e: KeyboardEvent) => {
        if (e.code === "Space") {
            this.isSpacePressed = false;
            this.updateCursor();
            return;
        }

        if ((e.key === "Shift" || e.key === "Alt") && this.action === "drawing") {
            this.refreshDrawingPreviewWithModifiers(e.shiftKey, e.altKey);
            return;
        }

        if (e.key === "Shift" && this.action === "rotating") {
            this.applyInteractiveRotation(this.cursorWorldX, this.cursorWorldY, false);
        }
    };

    private onDoubleClick = (e: MouseEvent) => {
        if (this.isReadOnly) return;

        const world = this.screenToWorld(e.clientX, e.clientY);
        const hit = getShapeAtPosition(world.x, world.y, this.shapes, this.viewport.scale);

        if (hit && hit.type === "text") {
            this.editingTextId = hit.id;
            this.clearSelection();
            this.render();

            const screen = this.worldToScreen(hit.startX, hit.startY);
            this.onRequestTextEdit?.({
                shapeId: hit.id,
                worldX: hit.startX,
                worldY: hit.startY,
                screenX: screen.x,
                screenY: screen.y,
                initialText: hit.text,
                fontSize: hit.fontSize ?? this.activeStyle.fontSize,
                fontFamily: hit.fontFamily ?? this.activeStyle.fontFamily,
                textAlign: hit.textAlign ?? this.activeStyle.textAlign,
                color: resolveThemeColor(hit.strokeColor ?? this.activeStyle.strokeColor, this.theme),
            });
            return;
        }

        this.clearSelection();
        this.render();
        const screen = this.worldToScreen(world.x, world.y);
        this.onRequestTextEdit?.({
            shapeId: null,
            worldX: world.x,
            worldY: world.y,
            screenX: screen.x,
            screenY: screen.y,
            initialText: "",
            fontSize: this.activeStyle.fontSize,
            fontFamily: this.activeStyle.fontFamily,
            textAlign: this.activeStyle.textAlign,
            color: resolveThemeColor(this.activeStyle.strokeColor, this.theme),
        });
    };

    private onPointerDown = (e: PointerEvent) => {
        // If user is typing in the inline text box, let this click blur & commit it cleanly
        if (document.activeElement instanceof HTMLTextAreaElement) {
            document.activeElement.blur();
            return;
        }

        this.lastClientX = e.clientX;
        this.lastClientY = e.clientY;
        this.hasMoved = false;

        if (this.tool === "hand" || this.isSpacePressed || e.button === 1) {
            e.preventDefault();
            this.stopFollowing();
            this.clicked = true;
            this.action = "panning";
            this.canvas.style.cursor = "grabbing";
            return;
        }

        if (this.isReadOnly) return;

        const world = this.screenToWorld(e.clientX, e.clientY);
        this.cursorWorldX = world.x;
        this.cursorWorldY = world.y;
        this.startX = world.x;
        this.startY = world.y;
        this.lastWorldX = world.x;
        this.lastWorldY = world.y;

        if (this.tool === "text") {
            e.preventDefault();
            this.clearSelection();
            this.render();

            const screen = this.worldToScreen(world.x, world.y);
            this.onRequestTextEdit?.({
                shapeId: null,
                worldX: world.x,
                worldY: world.y,
                screenX: screen.x,
                screenY: screen.y,
                initialText: "",
                fontSize: this.activeStyle.fontSize,
                fontFamily: this.activeStyle.fontFamily,
                textAlign: this.activeStyle.textAlign,
                color: resolveThemeColor(this.activeStyle.strokeColor, this.theme),
            });
            return;
        }

        this.clicked = true;

        if (this.tool === "eraser") {
            this.clearSelection();
            this.action = "erasing";
            this.erasingIds.clear();
            this.eraserTrail = [{ x: world.x, y: world.y, time: performance.now() }];
            this.startEraserTrailLoop();
            this.emitPresence({ eraserPoint: { x: world.x, y: world.y } });

            const hit = getShapeAtPosition(world.x, world.y, this.shapes, this.viewport.scale);
            if (hit) {
                this.erasingIds.add(hit.id);
            }
            this.render();
            return;
        }

        if (this.tool === "selection") {
            const selected = this.getSelectedShapes();

            if (selected.length === 1) {
                const only = selected[0]!;
                const ub = getUnrotatedShapeBounds(only);
                const cx = (ub.minX + ub.maxX) / 2;
                const cy = (ub.minY + ub.maxY) / 2;
                const angle = only.angle ?? 0;
                const local = rotatePoint(world.x, world.y, cx, cy, -angle);

                // 1A. Rotation handle (single shape)
                if (isPointOnRotationHandle(local.x, local.y, ub, this.viewport.scale)) {
                    this.action = "rotating";
                    this.rotatePivot = { x: cx, y: cy };
                    this.rotateStartPointerAngle = Math.atan2(world.y - cy, world.x - cx);
                    this.currentRotationDelta = 0;
                    this.captureActionSnapshot(selected);
                    this.canvas.style.cursor = "grabbing";
                    return;
                }

                // 1B. 8 resize handles (in shape's local rotated frame)
                const handle = getResizeHandleAtPosition(
                    local.x,
                    local.y,
                    ub,
                    this.viewport.scale
                );
                if (handle) {
                    this.action = "resizing";
                    this.activeHandle = handle;
                    this.resizeInitialBounds = { ...ub };
                    this.resizeInitialAngle = angle;
                    this.captureActionSnapshot(selected);
                    return;
                }

                // 2. Clicking anywhere inside the rotated selection area drags the shape
                if (
                    !e.shiftKey &&
                    isPointInSelectionBox(local.x, local.y, ub, this.viewport.scale)
                ) {
                    this.action = "moving";
                    this.captureActionSnapshot(selected);
                    return;
                }
            } else if (selected.length > 1) {
                const selectionBounds = getCombinedBounds(selected);
                if (selectionBounds) {
                    const cx = (selectionBounds.minX + selectionBounds.maxX) / 2;
                    const cy = (selectionBounds.minY + selectionBounds.maxY) / 2;

                    // 1A. Rotation handle (multi-select group)
                    if (
                        isPointOnRotationHandle(
                            world.x,
                            world.y,
                            selectionBounds,
                            this.viewport.scale
                        )
                    ) {
                        this.action = "rotating";
                        this.rotatePivot = { x: cx, y: cy };
                        this.rotateStartPointerAngle = Math.atan2(world.y - cy, world.x - cx);
                        this.currentRotationDelta = 0;
                        this.captureActionSnapshot(selected);
                        this.canvas.style.cursor = "grabbing";
                        return;
                    }

                    // 1B. 8 resize handles (group AABB)
                    const handle = getResizeHandleAtPosition(
                        world.x,
                        world.y,
                        selectionBounds,
                        this.viewport.scale
                    );
                    if (handle) {
                        this.action = "resizing";
                        this.activeHandle = handle;
                        this.resizeInitialBounds = { ...selectionBounds };
                        this.resizeInitialAngle = 0;
                        this.captureActionSnapshot(selected);
                        return;
                    }

                    // 2. Clicking anywhere inside the group selection area drags the group
                    if (
                        !e.shiftKey &&
                        isPointInSelectionBox(
                            world.x,
                            world.y,
                            selectionBounds,
                            this.viewport.scale
                        )
                    ) {
                        this.action = "moving";
                        this.captureActionSnapshot(selected);
                        return;
                    }
                }
            }

            // 3. Otherwise hit-test shapes under pointer
            const hit = getShapeAtPosition(world.x, world.y, this.shapes, this.viewport.scale);

            if (hit) {
                if (e.shiftKey) {
                    if (this.selectedIds.has(hit.id)) {
                        this.selectedIds.delete(hit.id);
                    } else {
                        this.selectedIds.add(hit.id);
                    }
                    this.action = "none";
                } else {
                    this.selectedIds = new Set([hit.id]);
                    this.action = "moving";
                    this.captureActionSnapshot(this.getSelectedShapes());
                }
                this.notifySelectionChange();
                this.render();
                return;
            }

            // 4. Clicked empty space -> start marquee drag box
            if (!e.shiftKey) {
                this.clearSelection();
                this.marqueeBaseSelection.clear();
            } else {
                this.marqueeBaseSelection = new Set(this.selectedIds);
            }
            this.action = "marquee";
            this.marqueeBox = {
                minX: world.x,
                maxX: world.x,
                minY: world.y,
                maxY: world.y,
            };
            this.emitPresence({
                marqueeBox: this.marqueeBox,
                selectedIds: Array.from(this.selectedIds),
            });
            this.render();
            return;
        }

        this.clearSelection();
        this.action = "drawing";

        if (this.tool === "freedraw") {
            this.currentFreedrawPoints = [{ x: world.x, y: world.y }];
        }
    };

    private onPointerMove = (e: PointerEvent) => {
        const world = this.screenToWorld(e.clientX, e.clientY);
        this.cursorWorldX = world.x;
        this.cursorWorldY = world.y;

        // Panning updates viewport FIRST so cursor-move carries the fresh viewport
        if (this.clicked && this.action === "panning") {
            const dx = e.clientX - this.lastClientX;
            const dy = e.clientY - this.lastClientY;
            this.lastClientX = e.clientX;
            this.lastClientY = e.clientY;

            this.viewport.offsetX += dx;
            this.viewport.offsetY += dy;

            const now = Date.now();
            if (now - this.lastViewportEmit >= FRAME_THROTTLE_MS) {
                this.lastViewportEmit = now;
                const updatedWorld = this.screenToWorld(e.clientX, e.clientY);
                this.sendMessage(
                    JSON.stringify({
                        type: "cursor-move",
                        payload: {
                            x: updatedWorld.x,
                            y: updatedWorld.y,
                            viewport: this.getViewportSync(),
                        },
                    })
                );
            }

            this.render();
            return;
        }

        // Eraser sends eraserPoint + skips competing cursor-move in the same tick
        if (this.clicked && !this.isReadOnly && this.action === "erasing") {
            this.eraserTrail.push({ x: world.x, y: world.y, time: performance.now() });
            this.startEraserTrailLoop();

            const now = Date.now();
            if (now - this.lastEraserEmit >= FRAME_THROTTLE_MS) {
                this.lastEraserEmit = now;
                this.emitPresence({
                    eraserPoint: { x: world.x, y: world.y },
                    viewport: this.getViewportSync(),
                });
            }

            const hit = getShapeAtPosition(world.x, world.y, this.shapes, this.viewport.scale);
            if (hit && !this.erasingIds.has(hit.id)) {
                this.erasingIds.add(hit.id);
            }
            this.render();
            return;
        }

        const now = Date.now();
        if (now - this.lastCursorEmit >= FRAME_THROTTLE_MS) {
            this.lastCursorEmit = now;
            this.sendMessage(
                JSON.stringify({
                    type: "cursor-move",
                    payload: {
                        x: world.x,
                        y: world.y,
                        viewport: this.getViewportSync(),
                    },
                })
            );
        }

        if (!this.clicked) {
            this.updateHoverCursor(world.x, world.y);
            return;
        }

        if (this.isReadOnly) return;

        if (this.action === "marquee") {
            this.marqueeBox = {
                minX: Math.min(this.startX, world.x),
                maxX: Math.max(this.startX, world.x),
                minY: Math.min(this.startY, world.y),
                maxY: Math.max(this.startY, world.y),
            };
            const matched = new Set<string>(this.marqueeBaseSelection);
            for (const s of this.shapes) {
                if (isShapeContainedInBox(s, this.marqueeBox)) {
                    matched.add(s.id);
                }
            }
            this.selectedIds = matched;
            this.emitPresence({
                marqueeBox: this.marqueeBox,
                selectedIds: Array.from(matched),
            });
            this.render();
            return;
        }

        if (this.action === "moving" && this.selectedIds.size > 0) {
            const dx = world.x - this.lastWorldX;
            const dy = world.y - this.lastWorldY;
            if (dx === 0 && dy === 0) return;

            this.hasMoved = true;
            this.lastWorldX = world.x;
            this.lastWorldY = world.y;

            const selected = this.getSelectedShapes();
            for (const s of selected) {
                translateShape(s, dx, dy);
            }
            this.render();
            this.emitThrottledMoves(selected);
            return;
        }

        if (this.action === "rotating" && this.rotatePivot && this.selectedIds.size > 0) {
            this.applyInteractiveRotation(world.x, world.y, e.shiftKey);
            return;
        }

        if (
            this.action === "resizing" &&
            this.selectedIds.size > 0 &&
            this.activeHandle &&
            this.resizeInitialBounds
        ) {
            this.hasMoved = true;
            const selected = this.getSelectedShapes();
            const isSingle = selected.length === 1;

            for (const target of selected) {
                const snapshot = this.actionSnapshot.get(target.id);
                if (!snapshot) continue;
                resizeShapeFromSnapshot(
                    this.ctx,
                    target,
                    snapshot,
                    this.resizeInitialBounds,
                    isSingle ? this.resizeInitialAngle : 0,
                    this.activeHandle,
                    world.x,
                    world.y,
                    isSingle
                );
            }
            this.render();
            this.emitThrottledMoves(selected);
            return;
        }

        if (this.action === "drawing") {
            if (this.tool === "freedraw") {
                const lastPt = this.currentFreedrawPoints[this.currentFreedrawPoints.length - 1];
                const minDist = 2 / this.viewport.scale;
                if (!lastPt || Math.hypot(world.x - lastPt.x, world.y - lastPt.y) >= minDist) {
                    this.currentFreedrawPoints.push({ x: world.x, y: world.y });
                }
            }

            const preview = this.buildShape("preview", world.x, world.y, e.shiftKey, e.altKey);
            if (!preview) return;

            this.localPreview = preview;
            this.render();
            this.emitThrottledPreview(preview);
        }
    };

    private onPointerUp = (e: PointerEvent) => {
        if (!this.clicked) return;
        this.clicked = false;

        if (this.action === "panning") {
            this.action = "none";
            this.updateCursor();
            return;
        }

        if (this.action === "marquee") {
            this.action = "none";
            this.marqueeBox = null;
            this.marqueeBaseSelection.clear();
            this.emitPresence({
                marqueeBox: null,
                selectedIds: Array.from(this.selectedIds),
            });
            this.notifySelectionChange();
            this.render();
            return;
        }

        if (this.action === "erasing") {
            this.action = "none";
            if (this.erasingIds.size > 0) {
                const removed = this.shapes
                    .filter((s) => this.erasingIds.has(s.id))
                    .map((s) => structuredClone(s));
                const idsToDelete = removed.map((s) => s.id);

                this.shapes = this.shapes.filter((s) => !this.erasingIds.has(s.id));
                this.erasingIds.clear();
                this.pushHistory({ type: "delete", shapes: removed });
                this.render();

                for (const shapeId of idsToDelete) {
                    this.sendMessage(
                        JSON.stringify({
                            type: "delete-shape",
                            opId: crypto.randomUUID(),
                            payload: { shapeId },
                        })
                    );
                }
            }
            return;
        }

        if (
            this.action === "moving" ||
            this.action === "resizing" ||
            this.action === "rotating"
        ) {
            if (this.hasMoved) {
                const selected = this.getSelectedShapes();
                const before = Array.from(this.actionSnapshot.values());
                const after = selected.map((s) => structuredClone(s));
                this.pushHistory({ type: "update", before, after });
                this.emitCommittedUpdates(selected);
            }
            this.actionSnapshot.clear();
            this.resizeInitialBounds = null;
            this.resizeInitialAngle = 0;
            this.rotatePivot = null;
            this.currentRotationDelta = 0;
            this.action = "none";
            this.activeHandle = null;
            this.hasMoved = false;
            this.updateHoverCursor(this.cursorWorldX, this.cursorWorldY);
            this.render();
            return;
        }

        if (this.action !== "drawing") {
            this.action = "none";
            return;
        }
        this.action = "none";
        this.localPreview = null;

        const world = this.screenToWorld(e.clientX, e.clientY);

        if (
            this.tool !== "freedraw" &&
            Math.abs(world.x - this.startX) < 2 &&
            Math.abs(world.y - this.startY) < 2
        ) {
            this.sendMessage(JSON.stringify({ type: "clear-preview" }));
            this.render();
            return;
        }

        const shape = this.buildShape(crypto.randomUUID(), world.x, world.y, e.shiftKey, e.altKey);
        this.currentFreedrawPoints = [];
        if (!shape) return;

        this.shapes.push(shape);
        this.pushHistory({ type: "add", shapes: [structuredClone(shape)] });
        this.sendMessage(JSON.stringify({ type: "clear-preview" }));
        this.render();
        this.sendMessage(
            JSON.stringify({
                type: "draw",
                opId: crypto.randomUUID(),
                payload: { shape },
            })
        );
    };

    // --- MODIFIER MATH ---

    private computeDrawEndpoints(
        rawEndX: number,
        rawEndY: number,
        shiftKey: boolean,
        altKey: boolean
    ): { x1: number; y1: number; x2: number; y2: number } {
        let dx = rawEndX - this.startX;
        let dy = rawEndY - this.startY;

        if (shiftKey) {
            if (this.tool === "line" || this.tool === "arrow") {
                const len = Math.hypot(dx, dy);
                const step = Math.PI / 12;
                const snappedAngle = Math.round(Math.atan2(dy, dx) / step) * step;
                dx = len * Math.cos(snappedAngle);
                dy = len * Math.sin(snappedAngle);
            } else {
                const size = Math.max(Math.abs(dx), Math.abs(dy));
                dx = Math.sign(dx || 1) * size;
                dy = Math.sign(dy || 1) * size;
            }
        }

        if (altKey) {
            return {
                x1: this.startX - dx,
                y1: this.startY - dy,
                x2: this.startX + dx,
                y2: this.startY + dy,
            };
        }

        return {
            x1: this.startX,
            y1: this.startY,
            x2: this.startX + dx,
            y2: this.startY + dy,
        };
    }

    private captureActionSnapshot(shapes: Shapes[]) {
        this.actionSnapshot.clear();
        for (const s of shapes) {
            this.actionSnapshot.set(s.id, structuredClone(s));
        }
    }

    private startEraserTrailLoop() {
        if (this.eraserRafId !== null) return;

        const tick = () => {
            const now = performance.now();
            this.eraserTrail = this.eraserTrail.filter(
                (pt) => now - pt.time < ERASER_TRAIL_LIFETIME_MS
            );

            let hasRemoteTrail = false;
            for (const p of this.remotePresences.values()) {
                if (p.eraserTrail.length > 0) {
                    p.eraserTrail = p.eraserTrail.filter(
                        (pt) => now - pt.time < ERASER_TRAIL_LIFETIME_MS
                    );
                    if (p.eraserTrail.length > 0) hasRemoteTrail = true;
                }
            }

            this.render();

            if (this.eraserTrail.length > 0 || hasRemoteTrail || this.action === "erasing") {
                this.eraserRafId = requestAnimationFrame(tick);
            } else {
                this.eraserRafId = null;
            }
        };

        this.eraserRafId = requestAnimationFrame(tick);
    }

    private emitThrottledMoves(shapes: Shapes[]) {
        const now = Date.now();
        if (now - this.lastMoveEmit >= FRAME_THROTTLE_MS) {
            this.lastMoveEmit = now;
            if (shapes.length === 1) {
                this.sendMessage(
                    JSON.stringify({ type: "shape-moving", payload: { shape: shapes[0] } })
                );
            } else if (shapes.length > 1) {
                this.sendMessage(
                    JSON.stringify({ type: "shapes-moving", payload: { shapes } })
                );
            }
        }
    }

    private emitThrottledPreview(previewShape: Shapes) {
        const now = Date.now();
        if (now - this.lastPreviewEmit >= FRAME_THROTTLE_MS) {
            this.lastPreviewEmit = now;
            this.sendMessage(JSON.stringify({ type: "draw-preview", payload: { previewShape } }));
        }
    }

    private buildShape(
        id: string,
        rawEndX: number,
        rawEndY: number,
        shiftKey: boolean = false,
        altKey: boolean = false
    ): Shapes | null {
        const base = {
            id,
            ...(id !== "preview" ? { orderKey: this.getNextTopOrderKey() } : {}),
            strokeColor: this.activeStyle.strokeColor,
            backgroundColor: this.activeStyle.backgroundColor,
            fillStyle: this.activeStyle.fillStyle,
            strokeWidth: this.activeStyle.strokeWidth,
            strokeStyle: this.activeStyle.strokeStyle,
            opacity: this.activeStyle.opacity,
            roundness: this.activeStyle.roundness,
        };

        if (this.tool === "freedraw") {
            if (this.currentFreedrawPoints.length === 0) return null;
            return {
                ...base,
                type: "freedraw",
                points: this.currentFreedrawPoints.map((p) => ({ ...p })),
            };
        }

        const { x1, y1, x2, y2 } = this.computeDrawEndpoints(rawEndX, rawEndY, shiftKey, altKey);

        switch (this.tool) {
            case "rect":
                return {
                    ...base,
                    type: "rect",
                    startX: x1,
                    startY: y1,
                    width: x2 - x1,
                    height: y2 - y1,
                };
            case "circle":
                return { ...base, type: "circle", startX: x1, startY: y1, endX: x2, endY: y2 };
            case "diamond":
                return { ...base, type: "diamond", startX: x1, startY: y1, endX: x2, endY: y2 };
            case "line":
                return { ...base, type: "line", startX: x1, startY: y1, endX: x2, endY: y2 };
            case "arrow":
                return { ...base, type: "arrow", startX: x1, startY: y1, endX: x2, endY: y2 };
            case "triangle":
                return { ...base, type: "triangle", startX: x1, startY: y1, endX: x2, endY: y2 };
            default:
                return null;
        }
    }

    private updateCursor() {
        if (this.tool === "hand" || this.isSpacePressed) {
            this.canvas.style.cursor = "grab";
        } else if (this.isReadOnly || this.tool === "selection") {
            this.canvas.style.cursor = "default";
        } else if (this.tool === "text") {
            this.canvas.style.cursor = "text";
        } else if (this.tool === "eraser") {
            this.canvas.style.cursor = "cell";
        } else {
            this.canvas.style.cursor = "crosshair";
        }
    }

    private updateHoverCursor(worldX: number, worldY: number) {
        if (this.tool === "hand" || this.isSpacePressed) {
            this.canvas.style.cursor = "grab";
            return;
        }
        if (this.isReadOnly) {
            this.canvas.style.cursor = "default";
            return;
        }
        if (this.tool === "text") {
            this.canvas.style.cursor = "text";
            return;
        }
        if (this.tool === "eraser") {
            this.canvas.style.cursor = "cell";
            return;
        }
        if (this.tool !== "selection") {
            this.canvas.style.cursor = "crosshair";
            return;
        }

        const selected = this.getSelectedShapes();

        if (selected.length === 1) {
            const only = selected[0]!;
            const ub = getUnrotatedShapeBounds(only);
            const cx = (ub.minX + ub.maxX) / 2;
            const cy = (ub.minY + ub.maxY) / 2;
            const angle = only.angle ?? 0;
            const local = rotatePoint(worldX, worldY, cx, cy, -angle);

            if (isPointOnRotationHandle(local.x, local.y, ub, this.viewport.scale)) {
                this.canvas.style.cursor = "grab";
                return;
            }
            const handle = getResizeHandleAtPosition(local.x, local.y, ub, this.viewport.scale);
            if (handle) {
                this.canvas.style.cursor = getCursorForHandle(handle, angle);
                return;
            }
            if (isPointInSelectionBox(local.x, local.y, ub, this.viewport.scale)) {
                this.canvas.style.cursor = "move";
                return;
            }
        } else if (selected.length > 1) {
            const selectionBounds = getCombinedBounds(selected);
            if (selectionBounds) {
                if (
                    isPointOnRotationHandle(
                        worldX,
                        worldY,
                        selectionBounds,
                        this.viewport.scale
                    )
                ) {
                    this.canvas.style.cursor = "grab";
                    return;
                }
                const handle = getResizeHandleAtPosition(
                    worldX,
                    worldY,
                    selectionBounds,
                    this.viewport.scale
                );
                if (handle) {
                    this.canvas.style.cursor = getCursorForHandle(handle, 0);
                    return;
                }
                if (
                    isPointInSelectionBox(
                        worldX,
                        worldY,
                        selectionBounds,
                        this.viewport.scale
                    )
                ) {
                    this.canvas.style.cursor = "move";
                    return;
                }
            }
        }

        const hit = getShapeAtPosition(worldX, worldY, this.shapes, this.viewport.scale);
        this.canvas.style.cursor = hit ? "move" : "default";
    }

    // --- RENDERING ---

    public render() {
        const ctx = this.ctx;
        const { offsetX, offsetY, scale } = this.viewport;
        const dpr = this.dpr;

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
        ctx.fillStyle = this.theme === "dark" ? "#121212" : "#f8fafc";
        ctx.fillRect(0, 0, window.innerWidth, window.innerHeight);

        ctx.setTransform(scale * dpr, 0, 0, scale * dpr, offsetX * dpr, offsetY * dpr);

        // Excalidraw-style infinite line grid
        if (this.showGrid) {
            const minorStep = 20;
            const majorStep = 100;
            const worldLeft = -offsetX / scale;
            const worldTop = -offsetY / scale;
            const worldRight = worldLeft + window.innerWidth / scale;
            const worldBottom = worldTop + window.innerHeight / scale;

            ctx.save();
            ctx.lineWidth = 1 / scale;

            if (scale >= 0.35) {
                const startX = Math.floor(worldLeft / minorStep) * minorStep;
                const startY = Math.floor(worldTop / minorStep) * minorStep;

                ctx.beginPath();
                for (let gx = startX; gx <= worldRight; gx += minorStep) {
                    if (Math.round(gx) % majorStep === 0) continue;
                    ctx.moveTo(gx, worldTop);
                    ctx.lineTo(gx, worldBottom);
                }
                for (let gy = startY; gy <= worldBottom; gy += minorStep) {
                    if (Math.round(gy) % majorStep === 0) continue;
                    ctx.moveTo(worldLeft, gy);
                    ctx.lineTo(worldRight, gy);
                }
                ctx.strokeStyle =
                    this.theme === "dark"
                        ? "rgba(255, 255, 255, 0.08)"
                        : "rgba(15, 23, 42, 0.09)";
                ctx.stroke();
            }

            const majorStartX = Math.floor(worldLeft / majorStep) * majorStep;
            const majorStartY = Math.floor(worldTop / majorStep) * majorStep;

            ctx.beginPath();
            for (let gx = majorStartX; gx <= worldRight; gx += majorStep) {
                ctx.moveTo(gx, worldTop);
                ctx.lineTo(gx, worldBottom);
            }
            for (let gy = majorStartY; gy <= worldBottom; gy += majorStep) {
                ctx.moveTo(worldLeft, gy);
                ctx.lineTo(worldRight, gy);
            }
            ctx.strokeStyle =
                this.theme === "dark"
                    ? "rgba(255, 255, 255, 0.18)"
                    : "rgba(15, 23, 42, 0.2)";
            ctx.stroke();
            ctx.restore();
        }

        // Committed shapes
        for (const shape of this.shapes) {
            if (shape.id === this.editingTextId) continue;
            const isMarkedForErase = this.erasingIds.has(shape.id);
            drawShape(ctx, shape, isMarkedForErase, this.theme);
        }

        // Styled live previews (local + every collaborator)
        if (this.localPreview) {
            drawShape(ctx, this.localPreview, false, this.theme);
        }
        for (const presence of this.remotePresences.values()) {
            if (presence.previewShape) {
                drawShape(ctx, presence.previewShape, false, this.theme);
            }
        }

        // Remote collaborator selections (rotated dashed border + horizontal name chip) & marquee boxes
        const padding = SELECTION_PADDING / scale;
        for (const presence of this.remotePresences.values()) {
            if (presence.selectedIds.length > 0) {
                const remoteSelected = this.shapes.filter((s) =>
                    presence.selectedIds.includes(s.id)
                );
                if (remoteSelected.length > 0) {
                    const combined = getCombinedBounds(remoteSelected);
                    ctx.save();
                    ctx.strokeStyle = presence.color;
                    ctx.lineWidth = 1.6 / scale;
                    ctx.setLineDash([6 / scale, 5 / scale]);

                    for (const s of remoteSelected) {
                        const ub = getUnrotatedShapeBounds(s);
                        const angle = s.angle ?? 0;
                        ctx.save();
                        if (angle !== 0) {
                            const cx = (ub.minX + ub.maxX) / 2;
                            const cy = (ub.minY + ub.maxY) / 2;
                            ctx.translate(cx, cy);
                            ctx.rotate(angle);
                            ctx.translate(-cx, -cy);
                        }
                        ctx.strokeRect(
                            ub.minX - padding,
                            ub.minY - padding,
                            ub.maxX - ub.minX + padding * 2,
                            ub.maxY - ub.minY + padding * 2
                        );
                        ctx.restore();
                    }

                    // Collaborator name chip on top-left of world AABB
                    if (combined) {
                        ctx.setLineDash([]);
                        ctx.translate(combined.minX - padding, combined.minY - padding);
                        ctx.scale(1 / scale, 1 / scale);
                        ctx.font = `600 10px ${getFontFamilyCSS("sans")}`;
                        const chipW = ctx.measureText(presence.username).width + 10;
                        ctx.fillStyle = presence.color;
                        ctx.beginPath();
                        ctx.roundRect(0, -18, chipW, 16, 4);
                        ctx.fill();
                        ctx.fillStyle = "#ffffff";
                        ctx.textBaseline = "middle";
                        ctx.fillText(presence.username, 5, -10);
                    }
                    ctx.restore();
                }
            }

            if (presence.marqueeBox) {
                const { minX, maxX, minY, maxY } = presence.marqueeBox;
                ctx.save();
                ctx.fillStyle = presence.color;
                ctx.globalAlpha = 0.12;
                ctx.fillRect(minX, minY, maxX - minX, maxY - minY);
                ctx.globalAlpha = 0.85;
                ctx.strokeStyle = presence.color;
                ctx.setLineDash([5 / scale, 4 / scale]);
                ctx.lineWidth = 1.2 / scale;
                ctx.strokeRect(minX, minY, maxX - minX, maxY - minY);
                ctx.restore();
            }
        }

        // Local selection box + 8 resize handles + rotation handle
        const selected = this.getSelectedShapes().filter((s) => s.id !== this.editingTextId);
        if (selected.length > 0) {
            const handleSize = HANDLE_SIZE / scale;
            const rotateOffset = ROTATE_HANDLE_OFFSET / scale;
            const rotateRadius = ROTATE_HANDLE_RADIUS / scale;

            const isSingle = selected.length === 1;
            const boxBounds = isSingle
                ? getUnrotatedShapeBounds(selected[0]!)
                : getCombinedBounds(selected);
            const boxAngle = isSingle ? (selected[0]!.angle ?? 0) : 0;

            if (boxBounds) {
                const left = boxBounds.minX - padding;
                const top = boxBounds.minY - padding;
                const boxW = boxBounds.maxX - boxBounds.minX + padding * 2;
                const boxH = boxBounds.maxY - boxBounds.minY + padding * 2;
                const midX = left + boxW / 2;
                const midY = top + boxH / 2;
                const rotateY = top - rotateOffset;

                ctx.save();

                // Individual rotated dashed outlines when multiple shapes are selected
                if (!isSingle) {
                    ctx.setLineDash([4 / scale, 4 / scale]);
                    ctx.strokeStyle = "rgba(59, 130, 246, 0.5)";
                    ctx.lineWidth = 1 / scale;
                    for (const s of selected) {
                        const ub = getUnrotatedShapeBounds(s);
                        const sAngle = s.angle ?? 0;
                        ctx.save();
                        if (sAngle !== 0) {
                            const scx = (ub.minX + ub.maxX) / 2;
                            const scy = (ub.minY + ub.maxY) / 2;
                            ctx.translate(scx, scy);
                            ctx.rotate(sAngle);
                            ctx.translate(-scx, -scy);
                        }
                        ctx.strokeRect(
                            ub.minX - padding / 2,
                            ub.minY - padding / 2,
                            ub.maxX - ub.minX + padding,
                            ub.maxY - ub.minY + padding
                        );
                        ctx.restore();
                    }
                }

                // Rotate the single-shape selection frame with the shape
                if (boxAngle !== 0) {
                    const cx = (boxBounds.minX + boxBounds.maxX) / 2;
                    const cy = (boxBounds.minY + boxBounds.maxY) / 2;
                    ctx.translate(cx, cy);
                    ctx.rotate(boxAngle);
                    ctx.translate(-cx, -cy);
                }

                // Outer solid selection frame
                ctx.setLineDash([]);
                ctx.strokeStyle = "#3b82f6";
                ctx.lineWidth = 1.5 / scale;
                ctx.strokeRect(left, top, boxW, boxH);

                // Rotation stem + circular handle above top-center
                ctx.beginPath();
                ctx.moveTo(midX, top);
                ctx.lineTo(midX, rotateY + rotateRadius);
                ctx.stroke();

                ctx.beginPath();
                ctx.arc(midX, rotateY, rotateRadius, 0, Math.PI * 2);
                ctx.fillStyle = this.action === "rotating" ? "#3b82f6" : "#ffffff";
                ctx.fill();
                ctx.stroke();

                // 4 corner handles + 4 edge midpoint handles
                const handles = [
                    [left, top],
                    [left + boxW, top],
                    [left, top + boxH],
                    [left + boxW, top + boxH],
                    [midX, top],
                    [midX, top + boxH],
                    [left, midY],
                    [left + boxW, midY],
                ];

                ctx.fillStyle = "#ffffff";
                for (const [hx, hy] of handles) {
                    ctx.fillRect(hx - handleSize / 2, hy - handleSize / 2, handleSize, handleSize);
                    ctx.strokeRect(hx - handleSize / 2, hy - handleSize / 2, handleSize, handleSize);
                }

                ctx.restore();

                // Live horizontal degree badge while actively rotating
                if (this.action === "rotating") {
                    const displayRad = isSingle
                        ? (selected[0]!.angle ?? 0)
                        : normalizeAngle(this.currentRotationDelta);
                    const deg = Math.round((displayRad * 180) / Math.PI) % 360;
                    const label = `${deg}°`;

                    const cx = (boxBounds.minX + boxBounds.maxX) / 2;
                    const cy = (boxBounds.minY + boxBounds.maxY) / 2;
                    const handleWorld = rotatePoint(midX, rotateY, cx, cy, boxAngle);

                    ctx.save();
                    ctx.translate(handleWorld.x, handleWorld.y);
                    ctx.scale(1 / scale, 1 / scale);
                    ctx.font = `600 11px ${getFontFamilyCSS("mono")}`;
                    const pillW = ctx.measureText(label).width + 14;
                    const pillH = 22;
                    ctx.fillStyle = "#171717";
                    ctx.strokeStyle = "#3b82f6";
                    ctx.lineWidth = 1.2;
                    ctx.beginPath();
                    ctx.roundRect(-pillW / 2, -32, pillW, pillH, 6);
                    ctx.fill();
                    ctx.stroke();

                    ctx.fillStyle = "#f5f5f5";
                    ctx.textAlign = "center";
                    ctx.textBaseline = "middle";
                    ctx.fillText(label, 0, -21);
                    ctx.restore();
                }
            }
        }

        // Local marquee drag box
        if (this.marqueeBox) {
            ctx.save();
            const { minX, maxX, minY, maxY } = this.marqueeBox;
            ctx.fillStyle = "rgba(59, 130, 246, 0.12)";
            ctx.strokeStyle = "rgba(59, 130, 246, 0.85)";
            ctx.lineWidth = 1 / scale;
            ctx.fillRect(minX, minY, maxX - minX, maxY - minY);
            ctx.strokeRect(minX, minY, maxX - minX, maxY - minY);
            ctx.restore();
        }

        // Local + Remote fading eraser trails
        const now = performance.now();
        this.drawEraserTrail(ctx, this.eraserTrail, now, scale);
        for (const presence of this.remotePresences.values()) {
            if (presence.eraserTrail.length > 1) {
                this.drawEraserTrail(ctx, presence.eraserTrail, now, scale);
            }
        }

        // Bigger, polished Excalidraw-style collaborator cursors
        for (const cursor of this.remotePresences.values()) {
            if (cursor.x === null || cursor.y === null) continue;
            ctx.save();
            ctx.translate(cursor.x, cursor.y);
            ctx.scale(1 / scale, 1 / scale);

            ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
            ctx.shadowBlur = 6;
            ctx.shadowOffsetY = 2;

            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(0, 22);
            ctx.lineTo(6.2, 16.8);
            ctx.lineTo(15, 16.8);
            ctx.closePath();
            ctx.fillStyle = cursor.color;
            ctx.fill();
            ctx.strokeStyle = this.theme === "dark" ? "#121212" : "#ffffff";
            ctx.lineWidth = 1.6;
            ctx.stroke();

            ctx.font = `600 12px ${getFontFamilyCSS("sans")}`;
            const textW = ctx.measureText(cursor.username).width;
            const labelW = textW + 16;
            const labelH = 24;
            ctx.fillStyle = cursor.color;
            ctx.beginPath();
            ctx.roundRect(14, 18, labelW, labelH, 12);
            ctx.fill();

            ctx.shadowColor = "transparent";
            ctx.fillStyle = "#ffffff";
            ctx.textBaseline = "middle";
            ctx.fillText(cursor.username, 22, 30);
            ctx.restore();
        }

        ctx.setTransform(1, 0, 0, 1, 0, 0);
    }

    private drawEraserTrail(
        ctx: CanvasRenderingContext2D,
        trail: EraserTrailPoint[],
        now: number,
        scale: number
    ) {
        if (trail.length < 2) return;
        ctx.save();
        ctx.lineCap = "round";
        ctx.lineJoin = "round";

        for (let i = 1; i < trail.length; i++) {
            const p0 = trail[i - 1]!;
            const p1 = trail[i]!;
            const age = now - p1.time;
            const life = Math.max(0, 1 - age / ERASER_TRAIL_LIFETIME_MS);
            if (life <= 0) continue;

            const progress = i / trail.length;
            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(p1.x, p1.y);
            ctx.strokeStyle =
                this.theme === "dark"
                    ? `rgba(210, 210, 220, ${(life * 0.45).toFixed(3)})`
                    : `rgba(100, 116, 139, ${(life * 0.45).toFixed(3)})`;
            ctx.lineWidth = (2 + progress * 10) / scale;
            ctx.stroke();
        }
        ctx.restore();
    }
}

// --- EXPORTED RENDERING & GEOMETRY HELPERS ---

export function drawShape(
    ctx: CanvasRenderingContext2D,
    shape: Shapes,
    isMarkedForErase: boolean,
    theme: CanvasTheme = "dark"
) {
    ctx.save();

    const angle = shape.angle ?? 0;
    if (angle !== 0) {
        const ub = getUnrotatedShapeBounds(shape);
        const cx = (ub.minX + ub.maxX) / 2;
        const cy = (ub.minY + ub.maxY) / 2;
        ctx.translate(cx, cy);
        ctx.rotate(angle);
        ctx.translate(-cx, -cy);
    }

    const baseAlpha = isMarkedForErase ? 0.25 : (shape.opacity ?? 1);
    const fillAlpha = shape.fillStyle === "translucent" ? baseAlpha * 0.3 : baseAlpha;

    const strokeColor = resolveThemeColor(shape.strokeColor, theme);

    ctx.globalAlpha = baseAlpha;
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = shape.strokeWidth ?? 1.5;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    if (shape.strokeStyle === "dashed") {
        ctx.setLineDash([8, 6]);
    } else if (shape.strokeStyle === "dotted") {
        ctx.setLineDash([2, 4]);
    } else {
        ctx.setLineDash([]);
    }

    const hasFill = Boolean(shape.backgroundColor && shape.backgroundColor !== "transparent");
    if (hasFill) {
        ctx.fillStyle = resolveThemeColor(shape.backgroundColor, theme);
    }

    drawShapeGeometry(ctx, shape, hasFill, baseAlpha, fillAlpha, strokeColor);
    ctx.restore();
}

function drawShapeGeometry(
    ctx: CanvasRenderingContext2D,
    shape: Shapes,
    hasFill: boolean,
    baseAlpha: number,
    fillAlpha: number,
    resolvedStroke: string
) {
    switch (shape.type) {
        case "rect": {
            const r = shape.roundness ?? 0;
            if (r > 0 && typeof ctx.roundRect === "function") {
                const x = Math.min(shape.startX, shape.startX + shape.width);
                const y = Math.min(shape.startY, shape.startY + shape.height);
                const w = Math.abs(shape.width);
                const h = Math.abs(shape.height);
                const clampedR = Math.min(r, w / 2, h / 2);

                ctx.beginPath();
                ctx.roundRect(x, y, w, h, clampedR);
                if (hasFill) {
                    ctx.globalAlpha = fillAlpha;
                    ctx.fill();
                    ctx.globalAlpha = baseAlpha;
                }
                ctx.stroke();
            } else {
                if (hasFill) {
                    ctx.globalAlpha = fillAlpha;
                    ctx.fillRect(shape.startX, shape.startY, shape.width, shape.height);
                    ctx.globalAlpha = baseAlpha;
                }
                ctx.strokeRect(shape.startX, shape.startY, shape.width, shape.height);
            }
            break;
        }
        case "circle": {
            const centreX = (shape.startX + shape.endX) / 2;
            const centreY = (shape.startY + shape.endY) / 2;
            const radiusX = Math.abs(shape.endX - shape.startX) / 2;
            const radiusY = Math.abs(shape.endY - shape.startY) / 2;

            ctx.beginPath();
            ctx.ellipse(centreX, centreY, radiusX, radiusY, 0, 0, Math.PI * 2);
            if (hasFill) {
                ctx.globalAlpha = fillAlpha;
                ctx.fill();
                ctx.globalAlpha = baseAlpha;
            }
            ctx.stroke();
            break;
        }
        case "diamond": {
            const midX = (shape.startX + shape.endX) / 2;
            const midY = (shape.startY + shape.endY) / 2;

            ctx.beginPath();
            ctx.moveTo(midX, shape.startY);
            ctx.lineTo(shape.endX, midY);
            ctx.lineTo(midX, shape.endY);
            ctx.lineTo(shape.startX, midY);
            ctx.closePath();
            if (hasFill) {
                ctx.globalAlpha = fillAlpha;
                ctx.fill();
                ctx.globalAlpha = baseAlpha;
            }
            ctx.stroke();
            break;
        }
        case "line": {
            ctx.beginPath();
            ctx.moveTo(shape.startX, shape.startY);
            ctx.lineTo(shape.endX, shape.endY);
            ctx.stroke();
            break;
        }
        case "arrow": {
            const headLength = 14 + (shape.strokeWidth ?? 1.5) * 2;
            const angle = Math.atan2(shape.endY - shape.startY, shape.endX - shape.startX);

            ctx.beginPath();
            ctx.moveTo(shape.startX, shape.startY);
            ctx.lineTo(shape.endX, shape.endY);
            ctx.moveTo(shape.endX, shape.endY);
            ctx.lineTo(
                shape.endX - headLength * Math.cos(angle - Math.PI / 6),
                shape.endY - headLength * Math.sin(angle - Math.PI / 6)
            );
            ctx.moveTo(shape.endX, shape.endY);
            ctx.lineTo(
                shape.endX - headLength * Math.cos(angle + Math.PI / 6),
                shape.endY - headLength * Math.sin(angle + Math.PI / 6)
            );
            ctx.stroke();
            break;
        }
        case "triangle": {
            drawTrianglePath(
                ctx,
                shape.startX,
                shape.startY,
                shape.endX,
                shape.endY,
                hasFill,
                baseAlpha,
                fillAlpha
            );
            break;
        }
        case "freedraw": {
            const pts = shape.points;
            if (pts.length === 0) break;

            ctx.beginPath();
            ctx.moveTo(pts[0]!.x, pts[0]!.y);

            if (pts.length === 1) {
                ctx.lineTo(pts[0]!.x + 0.1, pts[0]!.y + 0.1);
            } else {
                for (let i = 1; i < pts.length - 1; i++) {
                    const midX = (pts[i]!.x + pts[i + 1]!.x) / 2;
                    const midY = (pts[i]!.y + pts[i + 1]!.y) / 2;
                    ctx.quadraticCurveTo(pts[i]!.x, pts[i]!.y, midX, midY);
                }
                const last = pts[pts.length - 1]!;
                ctx.lineTo(last.x, last.y);
            }
            ctx.stroke();
            break;
        }
        case "text": {
            const fontSize = shape.fontSize ?? DEFAULT_FONT_SIZE;
            const lineHeight = fontSize * 1.25;
            const align = shape.textAlign ?? "left";

            ctx.font = `${fontSize}px ${getFontFamilyCSS(shape.fontFamily)}`;
            ctx.textBaseline = "top";
            ctx.textAlign = align;
            ctx.fillStyle = resolvedStroke;

            const drawX =
                align === "center"
                    ? shape.startX + shape.width / 2
                    : align === "right"
                      ? shape.startX + shape.width
                      : shape.startX;

            const lines = shape.text.split("\n");
            lines.forEach((line, idx) => {
                ctx.fillText(line, drawX, shape.startY + idx * lineHeight);
            });
            break;
        }
    }
}

function translateShape(shape: Shapes, dx: number, dy: number) {
    if (shape.type === "freedraw") {
        for (const p of shape.points) {
            p.x += dx;
            p.y += dy;
        }
        return;
    }

    shape.startX += dx;
    shape.startY += dy;

    if (
        shape.type === "circle" ||
        shape.type === "diamond" ||
        shape.type === "line" ||
        shape.type === "arrow" ||
        shape.type === "triangle"
    ) {
        shape.endX += dx;
        shape.endY += dy;
    }
}

function rotateShapeAroundPivot(orig: Shapes, pivot: Point, deltaAngle: number): Shapes {
    const copy = structuredClone(orig);
    const origAngle = orig.angle ?? 0;
    const ub = getUnrotatedShapeBounds(orig);
    const cx = (ub.minX + ub.maxX) / 2;
    const cy = (ub.minY + ub.maxY) / 2;

    const newCenter = rotatePoint(cx, cy, pivot.x, pivot.y, deltaAngle);
    translateShape(copy, newCenter.x - cx, newCenter.y - cy);
    copy.angle = normalizeAngle(origAngle + deltaAngle);
    return copy;
}

function resizeShapeFromSnapshot(
    ctx: CanvasRenderingContext2D,
    target: Shapes,
    orig: Shapes,
    initBounds: BoundingBox,
    initAngle: number,
    handle: ResizeHandle,
    mouseX: number,
    mouseY: number,
    isSingle: boolean
) {
    const oldCx = (initBounds.minX + initBounds.maxX) / 2;
    const oldCy = (initBounds.minY + initBounds.maxY) / 2;

    // For a rotated single shape, transform mouse into the shape's local unrotated space
    let effectiveMouseX = mouseX;
    let effectiveMouseY = mouseY;
    if (isSingle && initAngle !== 0) {
        const localMouse = rotatePoint(mouseX, mouseY, oldCx, oldCy, -initAngle);
        effectiveMouseX = localMouse.x;
        effectiveMouseY = localMouse.y;
    }

    // Allow x1 > x2 and y1 > y2 so dragging past the opposite edge flips smoothly
    let x1 = initBounds.minX;
    let x2 = initBounds.maxX;
    let y1 = initBounds.minY;
    let y2 = initBounds.maxY;

    if (handle.includes("w")) x1 = effectiveMouseX;
    if (handle.includes("e")) x2 = effectiveMouseX;
    if (handle.includes("n")) y1 = effectiveMouseY;
    if (handle.includes("s")) y2 = effectiveMouseY;

    const oldW = initBounds.maxX - initBounds.minX;
    const oldH = initBounds.maxY - initBounds.minY;
    const newW = x2 - x1; // Negative when flipped horizontally
    const newH = y2 - y1; // Negative when flipped vertically

    const mapX = (px: number) => (oldW === 0 ? x1 : x1 + ((px - initBounds.minX) / oldW) * newW);
    const mapY = (py: number) => (oldH === 0 ? y1 : y1 + ((py - initBounds.minY) / oldH) * newH);

    // Pin opposite edge in world space when resizing a rotated single shape
    const applyRotatedAnchorCompensation = () => {
        if (!isSingle || initAngle === 0) return;
        const newUb = getUnrotatedShapeBounds(target);
        const newLocalCx = (newUb.minX + newUb.maxX) / 2;
        const newLocalCy = (newUb.minY + newUb.maxY) / 2;
        const newWorldCenter = rotatePoint(newLocalCx, newLocalCy, oldCx, oldCy, initAngle);
        translateShape(target, newWorldCenter.x - newLocalCx, newWorldCenter.y - newLocalCy);
    };

    // Multi-select group containing an already-rotated child: scale uniformly & keep center mapped
    if (!isSingle && (orig.angle ?? 0) !== 0) {
        const origUb = getUnrotatedShapeBounds(orig);
        const origCx = (origUb.minX + origUb.maxX) / 2;
        const origCy = (origUb.minY + origUb.maxY) / 2;
        const nextCx = mapX(origCx);
        const nextCy = mapY(origCy);

        const sx = Math.abs(newW) / Math.max(oldW, 1);
        const sy = Math.abs(newH) / Math.max(oldH, 1);
        const scaleFactor =
            handle === "e" || handle === "w"
                ? sx
                : handle === "n" || handle === "s"
                  ? sy
                  : (sx + sy) / 2;

        const scalePoint = (px: number, py: number) => ({
            x: nextCx + (px - origCx) * scaleFactor,
            y: nextCy + (py - origCy) * scaleFactor,
        });

        const flippedOdd = (newW < 0) !== (newH < 0);
        target.angle = flippedOdd ? normalizeAngle(-(orig.angle ?? 0)) : orig.angle;

        if (target.type === "rect" && orig.type === "rect") {
            const w = Math.abs(orig.width) * scaleFactor;
            const h = Math.abs(orig.height) * scaleFactor;
            target.startX = nextCx - w / 2;
            target.startY = nextCy - h / 2;
            target.width = w;
            target.height = h;
            return;
        }
        if (target.type === "text" && orig.type === "text") {
            const nextFontSize = Math.max(
                MIN_FONT_SIZE,
                Math.min(MAX_FONT_SIZE, (orig.fontSize ?? DEFAULT_FONT_SIZE) * Math.max(scaleFactor, 0.1))
            );
            const { width, height } = measureTextBounds(
                ctx,
                orig.text,
                nextFontSize,
                orig.fontFamily ?? "sans"
            );
            target.fontSize = nextFontSize;
            target.width = width;
            target.height = height;
            target.startX = nextCx - width / 2;
            target.startY = nextCy - height / 2;
            return;
        }
        if (target.type === "freedraw" && orig.type === "freedraw") {
            target.points = orig.points.map((p) => scalePoint(p.x, p.y));
            return;
        }
        if (
            (target.type === "circle" && orig.type === "circle") ||
            (target.type === "diamond" && orig.type === "diamond") ||
            (target.type === "line" && orig.type === "line") ||
            (target.type === "arrow" && orig.type === "arrow") ||
            (target.type === "triangle" && orig.type === "triangle")
        ) {
            const p1 = scalePoint(orig.startX, orig.startY);
            const p2 = scalePoint(orig.endX, orig.endY);
            target.startX = p1.x;
            target.startY = p1.y;
            target.endX = p2.x;
            target.endY = p2.y;
            return;
        }
    }

    if (target.type === "rect" && orig.type === "rect") {
        const p1x = mapX(orig.startX);
        const p1y = mapY(orig.startY);
        const p2x = mapX(orig.startX + orig.width);
        const p2y = mapY(orig.startY + orig.height);

        target.startX = Math.min(p1x, p2x);
        target.startY = Math.min(p1y, p2y);
        target.width = Math.abs(p2x - p1x);
        target.height = Math.abs(p2y - p1y);
        applyRotatedAnchorCompensation();
        return;
    }

    if (target.type === "text" && orig.type === "text") {
        const ratio =
            handle === "e" || handle === "w"
                ? Math.abs(newW) / Math.max(oldW, 1)
                : Math.abs(newH) / Math.max(oldH, 1);

        const nextFontSize = Math.max(
            MIN_FONT_SIZE,
            Math.min(MAX_FONT_SIZE, (orig.fontSize ?? DEFAULT_FONT_SIZE) * Math.max(ratio, 0.1))
        );
        const { width, height } = measureTextBounds(
            ctx,
            orig.text,
            nextFontSize,
            orig.fontFamily ?? "sans"
        );

        target.fontSize = nextFontSize;
        target.width = width;
        target.height = height;

        if (isSingle) {
            const flippedX = x2 < x1;
            const flippedY = y2 < y1;

            if (handle.includes("w")) {
                target.startX = flippedX ? initBounds.maxX : initBounds.maxX - width;
            } else if (handle.includes("e")) {
                target.startX = flippedX ? initBounds.minX - width : initBounds.minX;
            } else {
                target.startX = orig.startX;
            }

            if (handle.includes("n")) {
                target.startY = flippedY ? initBounds.maxY : initBounds.maxY - height;
            } else if (handle.includes("s")) {
                target.startY = flippedY ? initBounds.minY - height : initBounds.minY;
            } else {
                target.startY = orig.startY;
            }

            applyRotatedAnchorCompensation();
            return;
        }

        const p1x = mapX(orig.startX);
        const p1y = mapY(orig.startY);
        const p2x = mapX(orig.startX + orig.width);
        const p2y = mapY(orig.startY + orig.height);

        target.startX = Math.min(p1x, p2x);
        target.startY = Math.min(p1y, p2y);
        return;
    }

    if (target.type === "freedraw" && orig.type === "freedraw") {
        target.points = orig.points.map((p) => ({
            x: mapX(p.x),
            y: mapY(p.y),
        }));
        applyRotatedAnchorCompensation();
        return;
    }

    if (
        (target.type === "circle" && orig.type === "circle") ||
        (target.type === "diamond" && orig.type === "diamond") ||
        (target.type === "line" && orig.type === "line") ||
        (target.type === "arrow" && orig.type === "arrow") ||
        (target.type === "triangle" && orig.type === "triangle")
    ) {
        target.startX = mapX(orig.startX);
        target.startY = mapY(orig.startY);
        target.endX = mapX(orig.endX);
        target.endY = mapY(orig.endY);
        applyRotatedAnchorCompensation();
    }
}

function measureTextBounds(
    ctx: CanvasRenderingContext2D,
    text: string,
    fontSize: number,
    fontFamily: FontFamily = "sans"
) {
    ctx.save();
    ctx.font = `${fontSize}px ${getFontFamilyCSS(fontFamily)}`;
    const lines = text.split("\n");
    let maxWidth = 0;
    for (const line of lines) {
        const w = ctx.measureText(line).width;
        if (w > maxWidth) maxWidth = w;
    }
    ctx.restore();

    const lineHeight = fontSize * 1.25;
    return {
        width: Math.max(maxWidth, fontSize * 0.6),
        height: Math.max(lines.length * lineHeight, lineHeight),
    };
}

function drawTrianglePath(
    ctx: CanvasRenderingContext2D,
    startX: number,
    startY: number,
    endX: number,
    endY: number,
    hasFill: boolean,
    baseAlpha: number,
    fillAlpha: number
) {
    const topX = (startX + endX) / 2;
    const topY = startY;

    ctx.beginPath();
    ctx.moveTo(topX, topY);
    ctx.lineTo(endX, endY);
    ctx.lineTo(startX, endY);
    ctx.closePath();
    if (hasFill) {
        ctx.globalAlpha = fillAlpha;
        ctx.fill();
        ctx.globalAlpha = baseAlpha;
    }
    ctx.stroke();
}