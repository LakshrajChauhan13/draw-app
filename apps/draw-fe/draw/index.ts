import { ShapeType } from "@/app/component/Canvas";
import {
    BoundingBox,
    getCombinedBounds,
    getCursorForHandle,
    getResizeHandleAtPosition,
    getShapeAtPosition,
    getUnrotatedShapeBounds,
    isPointInSelectionBox,
    isPointOnRotationHandle,
    isShapeContainedInBox,
    ResizeHandle,
    rotatePoint,
} from "@/utils/hitDetection";
import { generateOrderKeyBetween } from "@repo/common/types";
import { SendMessage } from "react-use-websocket";
import {
    getOutermostGroupId,
    measureTextBounds,
    remapGroupIds,
    resizeShapeFromSnapshot,
    rotateShapeAroundPivot,
    translateShape,
} from "./geometry";
import { drawShape, renderCanvasScene } from "./renderer";
import {
    CanvasTheme,
    ContextMenuRequest,
    DEFAULT_FONT_SIZE,
    DEFAULT_SHAPE_STYLE,
    ERASER_TRAIL_LIFETIME_MS,
    EraserTrailPoint,
    FONT_STEP,
    FontFamily,
    FRAME_THROTTLE_MS,
    getColorForUser,
    HistoryEntry,
    MAX_FONT_SIZE,
    MAX_HISTORY,
    MAX_ZOOM,
    MIN_FONT_SIZE,
    MIN_ZOOM,
    Point,
    RemotePresence,
    resolveThemeColor,
    ROTATION_SNAP_RAD,
    Shapes,
    ShapeStyle,
    TextAlign,
    TextEditRequest,
    Viewport,
    ViewportSync,
} from "./types";

// Re-export so all existing `@/draw` imports continue working untouched
export * from "./types";
export { drawShape } from "./renderer";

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
    private onContextMenu?: (req: ContextMenuRequest | null) => void;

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

    // Selection, grouping, resize, rotate, marquee, freedraw, eraser & text state
    private selectedIds: Set<string> = new Set();
    private editingGroupId: string | null = null;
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
            onContextMenu?: (req: ContextMenuRequest | null) => void;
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
        this.onContextMenu = callbacks?.onContextMenu;

        this.handleResize();
        this.attachListeners();
        this.updateCursor();
        this.render();
    }

    // --- PUBLIC API ---

    public getRoomRevision(): number {
        return this.roomRevision;
    }

    public hasClipboard(): boolean {
        return this.clipboard.length > 0;
    }

    public areSelectedLocked(): boolean {
        const selected = this.getSelectedShapes();
        return selected.length > 0 && selected.every((s) => Boolean(s.locked));
    }

    public canGroupSelected(): boolean {
        const selected = this.getSelectedShapes();
        if (selected.length < 2 || selected.some((s) => s.locked)) return false;
        const firstGroup = getOutermostGroupId(selected[0]!);
        if (firstGroup && selected.every((s) => getOutermostGroupId(s) === firstGroup)) {
            return false;
        }
        return true;
    }

    public canUngroupSelected(): boolean {
        const selected = this.getSelectedShapes();
        return selected.some(
            (s) => !s.locked && Boolean(s.groupIds && s.groupIds.length > 0)
        );
    }

    public groupSelected() {
        if (this.isReadOnly || !this.canGroupSelected()) return;
        const selected = this.getSelectedShapes().filter((s) => !s.locked);
        if (selected.length < 2) return;

        const before = selected.map((s) => structuredClone(s));
        const newGroupId = crypto.randomUUID();
        for (const s of selected) {
            s.groupIds = [...(s.groupIds ?? []), newGroupId];
        }
        const after = selected.map((s) => structuredClone(s));

        this.editingGroupId = null;
        this.pushHistory({ type: "update", before, after });
        this.emitCommittedUpdates(selected);
        this.notifySelectionChange();
        this.render();
    }

    public ungroupSelected() {
        if (this.isReadOnly || !this.canUngroupSelected()) return;
        const selected = this.getSelectedShapes().filter(
            (s) => !s.locked && s.groupIds && s.groupIds.length > 0
        );
        if (selected.length === 0) return;

        const groupsToDissolve = new Set<string>();
        for (const s of selected) {
            const gid = getOutermostGroupId(s);
            if (gid) groupsToDissolve.add(gid);
        }

        const affected = this.shapes.filter(
            (s) =>
                !s.locked &&
                Boolean(s.groupIds?.some((gid) => groupsToDissolve.has(gid)))
        );
        if (affected.length === 0) return;

        const before = affected.map((s) => structuredClone(s));
        for (const s of affected) {
            const nextIds = (s.groupIds ?? []).filter((gid) => !groupsToDissolve.has(gid));
            s.groupIds = nextIds.length > 0 ? nextIds : undefined;
        }
        const after = affected.map((s) => structuredClone(s));

        this.editingGroupId = null;
        this.pushHistory({ type: "update", before, after });
        this.emitCommittedUpdates(affected);
        this.notifySelectionChange();
        this.render();
    }

    public toggleLockSelected() {
        if (this.isReadOnly || this.selectedIds.size === 0) return;
        const selected = this.getSelectedShapes();
        if (selected.length === 0) return;

        const nextLocked = !selected.every((s) => Boolean(s.locked));
        const before = selected.map((s) => structuredClone(s));
        for (const s of selected) {
            s.locked = nextLocked;
        }
        const after = selected.map((s) => structuredClone(s));

        this.pushHistory({ type: "update", before, after });
        this.emitCommittedUpdates(selected);
        this.notifySelectionChange();
        this.updateHoverCursor(this.cursorWorldX, this.cursorWorldY);
        this.render();
    }

    public copySelected() {
        if (this.selectedIds.size === 0) return;
        this.clipboard = this.getSelectedShapes().map((s) => structuredClone(s));
    }

    public pasteAt(worldX?: number, worldY?: number) {
        if (this.isReadOnly || this.clipboard.length === 0) return;
        const targetX = worldX ?? this.cursorWorldX;
        const targetY = worldY ?? this.cursorWorldY;
        const bounds = getCombinedBounds(this.clipboard);
        let dx = 20;
        let dy = 20;
        if (bounds) {
            dx = targetX - (bounds.minX + bounds.maxX) / 2;
            dy = targetY - (bounds.minY + bounds.maxY) / 2;
        }

        const pasted = this.clipboard.map((s) => structuredClone(s));
        remapGroupIds(pasted);
        for (const copy of pasted) {
            copy.id = crypto.randomUUID();
            copy.version = undefined;
            copy.locked = false;
            copy.orderKey = this.getNextTopOrderKey();
            translateShape(copy, dx, dy);
            this.shapes.push(copy);
        }

        this.editingGroupId = null;
        this.selectedIds = new Set(pasted.map((p) => p.id));
        this.pushHistory({ type: "add", shapes: pasted.map((p) => structuredClone(p)) });
        for (const p of pasted) {
            this.sendMessage(
                JSON.stringify({ type: "draw", opId: crypto.randomUUID(), payload: { shape: p } })
            );
        }
        this.switchToSelectionTool();
        this.notifySelectionChange();
        this.render();
    }

    public selectAll() {
        this.editingGroupId = null;
        this.switchToSelectionTool();
        this.selectedIds = new Set(this.shapes.map((s) => s.id));
        this.notifySelectionChange();
        this.render();
    }

    public measureTextBoxWidth(text: string, fontSize: number, fontFamily: FontFamily): number {
        const { width } = measureTextBounds(this.ctx, text || "M", fontSize, fontFamily);
        return Math.ceil((width + fontSize * 1.2) * this.viewport.scale);
    }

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
            if (!shapeId) this.sendMessage(JSON.stringify({ type: "clear-preview" }));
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
                    JSON.stringify({ type: "shape-moving", payload: { shape: liveCopy } })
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

        this.sendMessage(JSON.stringify({ type: "draw-preview", payload: { previewShape } }));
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
            if (target) target.version = payload.version;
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
        if (viewport) presence.viewport = viewport;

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

        if (payload.selectedIds !== undefined) presence.selectedIds = payload.selectedIds;
        if (payload.marqueeBox !== undefined) presence.marqueeBox = payload.marqueeBox;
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
            if (this.followingUserId === userId) this.stopFollowing();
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
                JSON.stringify({ type: "draw", opId: crypto.randomUUID(), payload: { shape } })
            );
        }
        this.switchToSelectionTool();
        this.notifySelectionChange();
        this.render();
    }

    public updateStyle(patch: Partial<ShapeStyle>) {
        this.activeStyle = { ...this.activeStyle, ...patch };
        const selected = this.getSelectedShapes().filter((s) => !s.locked);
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
                if (patch.textAlign !== undefined) s.textAlign = patch.textAlign;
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

        const clones = selected.map((s) => structuredClone(s));
        remapGroupIds(clones);
        for (const copy of clones) {
            copy.id = crypto.randomUUID();
            copy.version = undefined;
            copy.locked = false;
            copy.orderKey = this.getNextTopOrderKey();
            translateShape(copy, 20, 20);
            this.shapes.push(copy);
        }

        this.editingGroupId = null;
        this.selectedIds = new Set(clones.map((c) => c.id));
        this.pushHistory({ type: "add", shapes: clones.map((c) => structuredClone(c)) });

        for (const c of clones) {
            this.sendMessage(
                JSON.stringify({ type: "draw", opId: crypto.randomUUID(), payload: { shape: c } })
            );
        }
        this.notifySelectionChange();
        this.render();
    }

    public deleteSelected() {
        if (this.isReadOnly || this.selectedIds.size === 0) return;
        const toDelete = this.getSelectedShapes()
            .filter((s) => !s.locked)
            .map((s) => structuredClone(s));
        if (toDelete.length === 0) return;

        const idsToDelete = new Set(toDelete.map((s) => s.id));
        this.shapes = this.shapes.filter((s) => !idsToDelete.has(s.id));
        idsToDelete.forEach((id) => this.selectedIds.delete(id));
        this.editingGroupId = null;
        this.pushHistory({ type: "delete", shapes: toDelete });
        this.notifySelectionChange();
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
        const unlockedIds = new Set(
            this.getSelectedShapes()
                .filter((s) => !s.locked)
                .map((s) => s.id)
        );
        if (unlockedIds.size === 0) return;

        this.ensureOrderKeys();
        const beforeIds = this.shapes.map((s) => s.id);
        const unselected = this.shapes.filter((s) => !unlockedIds.has(s.id));
        const selected = this.shapes.filter((s) => unlockedIds.has(s.id));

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
        const unlockedIds = new Set(
            this.getSelectedShapes()
                .filter((s) => !s.locked)
                .map((s) => s.id)
        );
        if (unlockedIds.size === 0) return;

        this.ensureOrderKeys();
        const beforeIds = this.shapes.map((s) => s.id);
        const selected = this.shapes.filter((s) => unlockedIds.has(s.id));
        const unselected = this.shapes.filter((s) => !unlockedIds.has(s.id));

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
        const unlockedIds = new Set(
            this.getSelectedShapes()
                .filter((s) => !s.locked)
                .map((s) => s.id)
        );
        if (unlockedIds.size === 0) return;

        this.ensureOrderKeys();
        const beforeIds = this.shapes.map((s) => s.id);
        const moved: Shapes[] = [];

        for (let i = this.shapes.length - 2; i >= 0; i--) {
            if (unlockedIds.has(this.shapes[i]!.id) && !unlockedIds.has(this.shapes[i + 1]!.id)) {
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
        const unlockedIds = new Set(
            this.getSelectedShapes()
                .filter((s) => !s.locked)
                .map((s) => s.id)
        );
        if (unlockedIds.size === 0) return;

        this.ensureOrderKeys();
        const beforeIds = this.shapes.map((s) => s.id);
        const moved: Shapes[] = [];

        for (let i = 1; i < this.shapes.length; i++) {
            if (unlockedIds.has(this.shapes[i]!.id) && !unlockedIds.has(this.shapes[i - 1]!.id)) {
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
            JSON.stringify({ type: "draw", opId: crypto.randomUUID(), payload: { shape: newShape } })
        );
    }

    // --- REMOTE SHAPE MUTATIONS ---

    public addRemoteShape(shape: Shapes, roomRevision?: number) {
        if (roomRevision !== undefined && roomRevision > this.roomRevision) {
            this.roomRevision = roomRevision;
        }
        const existingIdx = this.shapes.findIndex((s) => s.id === shape.id);
        if (existingIdx !== -1) this.shapes[existingIdx] = shape;
        else this.shapes.push(shape);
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
            if (updatedShape.orderKey) this.sortShapesByOrderKey();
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
            if (this.selectedIds.delete(shapeId)) this.notifySelectionChange();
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
        this.canvas.removeEventListener("contextmenu", this.onContextMenuEvent);
        window.removeEventListener("pointermove", this.onPointerMove);
        window.removeEventListener("pointerup", this.onPointerUp);
        window.removeEventListener("pointercancel", this.onPointerUp);
        this.canvas.removeEventListener("wheel", this.onWheel);
        window.removeEventListener("keydown", this.onKeyDown);
        window.removeEventListener("keyup", this.onKeyUp);
        window.removeEventListener("resize", this.handleResize);
        if (this.eraserRafId !== null) cancelAnimationFrame(this.eraserRafId);
    }

    public render() {
        renderCanvasScene(this.ctx, {
            viewport: this.viewport,
            dpr: this.dpr,
            theme: this.theme,
            showGrid: this.showGrid,
            shapes: this.shapes,
            editingTextId: this.editingTextId,
            erasingIds: this.erasingIds,
            localPreview: this.localPreview,
            selectedShapes: this.getSelectedShapes(),
            editingGroupId: this.editingGroupId,
            isRotating: this.action === "rotating",
            currentRotationDelta: this.currentRotationDelta,
            marqueeBox: this.marqueeBox,
            eraserTrail: this.eraserTrail,
            remotePresences: this.remotePresences,
        });
    }

    // --- PRIVATE HELPERS ---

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
        this.sendMessage(JSON.stringify({ type: "presence-update", payload }));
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

    // Expands a clicked shape into all siblings of its outermost group (unless editing inside that group)
    private resolveSelectionGroupIds(hit: Shapes): string[] {
        const outerGroup = getOutermostGroupId(hit);
        if (!outerGroup || outerGroup === this.editingGroupId) {
            return [hit.id];
        }
        return this.shapes
            .filter((s) => s.groupIds?.includes(outerGroup))
            .map((s) => s.id);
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
        if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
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
        this.editingGroupId = null;
        if (this.selectedIds.size > 0) {
            this.selectedIds.clear();
            this.notifySelectionChange();
        }
    }

    private recordReorder(beforeIds: string[]) {
        const afterIds = this.shapes.map((s) => s.id);
        if (beforeIds.some((id, idx) => id !== afterIds[idx])) {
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
        for (const leftover of byId.values()) ordered.push(leftover);
        this.shapes = ordered;
    }

    private screenToWorld(clientX: number, clientY: number) {
        const rect = this.canvas.getBoundingClientRect();
        return {
            x: (clientX - rect.left - this.viewport.offsetX) / this.viewport.scale,
            y: (clientY - rect.top - this.viewport.offsetY) / this.viewport.scale,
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
        this.canvas.addEventListener("contextmenu", this.onContextMenuEvent);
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
        this.onContextMenu?.(null);
        this.render();
    };

    private onContextMenuEvent = (e: MouseEvent) => {
        e.preventDefault();
        if (document.activeElement instanceof HTMLTextAreaElement) {
            document.activeElement.blur();
        }

        const world = this.screenToWorld(e.clientX, e.clientY);

        if (!this.isReadOnly) {
            const selected = this.getSelectedShapes();
            let insideActiveSelection = false;

            if (selected.length === 1) {
                const only = selected[0]!;
                const ub = getUnrotatedShapeBounds(only);
                const cx = (ub.minX + ub.maxX) / 2;
                const cy = (ub.minY + ub.maxY) / 2;
                const local = rotatePoint(world.x, world.y, cx, cy, -(only.angle ?? 0));
                insideActiveSelection = isPointInSelectionBox(
                    local.x,
                    local.y,
                    ub,
                    this.viewport.scale
                );
            } else if (selected.length > 1) {
                const bounds = getCombinedBounds(selected);
                if (bounds) {
                    insideActiveSelection = isPointInSelectionBox(
                        world.x,
                        world.y,
                        bounds,
                        this.viewport.scale
                    );
                }
            }

            if (!insideActiveSelection) {
                const hit = getShapeAtPosition(world.x, world.y, this.shapes, this.viewport.scale);
                if (hit) {
                    this.switchToSelectionTool();
                    this.selectedIds = new Set(this.resolveSelectionGroupIds(hit));
                    this.notifySelectionChange();
                    this.render();
                } else {
                    this.clearSelection();
                    this.render();
                }
            }
        }

        this.onContextMenu?.({
            screenX: e.clientX,
            screenY: e.clientY,
            worldX: world.x,
            worldY: world.y,
        });
    };

    private onWheel = (e: WheelEvent) => {
        e.preventDefault();
        this.onContextMenu?.(null);
        this.stopFollowing();

        if (e.ctrlKey || e.metaKey) {
            const rect = this.canvas.getBoundingClientRect();
            const zoomFactor = e.deltaY < 0 ? 1.08 : 0.92;
            this.zoomAtPoint(
                e.clientX - rect.left,
                e.clientY - rect.top,
                this.viewport.scale * zoomFactor
            );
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
                const origAngle = this.actionSnapshot.get(onlyId)?.angle ?? 0;
                const snapped =
                    Math.round((origAngle + delta) / ROTATION_SNAP_RAD) * ROTATION_SNAP_RAD;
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
            if (!orig || orig.locked) continue;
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
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;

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
            this.onContextMenu?.(null);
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
            if (lower === "g" && !e.shiftKey) {
                e.preventDefault();
                this.groupSelected();
                return;
            }
            if (lower === "g" && e.shiftKey) {
                e.preventDefault();
                this.ungroupSelected();
                return;
            }
            if (lower === "l" && e.shiftKey && this.selectedIds.size > 0) {
                e.preventDefault();
                this.toggleLockSelected();
                return;
            }
            if (lower === "c" && this.selectedIds.size > 0) {
                e.preventDefault();
                this.copySelected();
                return;
            }
            if (lower === "v" && this.clipboard.length > 0) {
                e.preventDefault();
                this.pasteAt();
                return;
            }
            if (lower === "d" && this.selectedIds.size > 0) {
                e.preventDefault();
                this.duplicateSelected();
                return;
            }
            if (lower === "a") {
                e.preventDefault();
                this.selectAll();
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
                    (s): s is Extract<Shapes, { type: "text" }> => s.type === "text" && !s.locked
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
            const unlocked = this.getSelectedShapes().filter((s) => !s.locked);
            if (unlocked.length === 0) return;

            const step = e.shiftKey ? 10 : 1;
            const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
            const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;

            const before = unlocked.map((s) => structuredClone(s));
            for (const s of unlocked) translateShape(s, dx, dy);
            this.emitCommittedUpdates(unlocked);
            this.pushHistory({
                type: "update",
                before,
                after: unlocked.map((s) => structuredClone(s)),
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

        if (hit) {
            // Double-clicking a grouped shape enters the group to edit that single child
            const outerGroup = getOutermostGroupId(hit);
            if (outerGroup && this.editingGroupId !== outerGroup) {
                this.editingGroupId = outerGroup;
                this.selectedIds = new Set([hit.id]);
                this.switchToSelectionTool();
                this.notifySelectionChange();
                this.render();
                return;
            }

            if (hit.type === "text") {
                if (hit.locked) return;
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
                    color: resolveThemeColor(
                        hit.strokeColor ?? this.activeStyle.strokeColor,
                        this.theme
                    ),
                });
                return;
            }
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
        if (e.button === 2) return; // Handled by onContextMenuEvent

        this.onContextMenu?.(null);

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
            if (hit && !hit.locked) this.erasingIds.add(hit.id);
            this.render();
            return;
        }

        if (this.tool === "selection") {
            const selected = this.getSelectedShapes();
            const anyLocked = selected.some((s) => s.locked);
            const allLocked = selected.length > 0 && selected.every((s) => s.locked);

            if (selected.length === 1) {
                const only = selected[0]!;
                const ub = getUnrotatedShapeBounds(only);
                const cx = (ub.minX + ub.maxX) / 2;
                const cy = (ub.minY + ub.maxY) / 2;
                const angle = only.angle ?? 0;
                const local = rotatePoint(world.x, world.y, cx, cy, -angle);

                if (!anyLocked) {
                    if (isPointOnRotationHandle(local.x, local.y, ub, this.viewport.scale)) {
                        this.action = "rotating";
                        this.rotatePivot = { x: cx, y: cy };
                        this.rotateStartPointerAngle = Math.atan2(world.y - cy, world.x - cx);
                        this.currentRotationDelta = 0;
                        this.captureActionSnapshot(selected);
                        this.canvas.style.cursor = "grabbing";
                        return;
                    }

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
                }

                if (
                    !e.shiftKey &&
                    isPointInSelectionBox(local.x, local.y, ub, this.viewport.scale)
                ) {
                    if (!allLocked) {
                        this.action = "moving";
                        this.captureActionSnapshot(selected);
                    }
                    return;
                }
            } else if (selected.length > 1) {
                const selectionBounds = getCombinedBounds(selected);
                if (selectionBounds) {
                    const cx = (selectionBounds.minX + selectionBounds.maxX) / 2;
                    const cy = (selectionBounds.minY + selectionBounds.maxY) / 2;

                    if (!anyLocked) {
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
                    }

                    if (
                        !e.shiftKey &&
                        isPointInSelectionBox(
                            world.x,
                            world.y,
                            selectionBounds,
                            this.viewport.scale
                        )
                    ) {
                        if (!allLocked) {
                            this.action = "moving";
                            this.captureActionSnapshot(selected.filter((s) => !s.locked));
                        }
                        return;
                    }
                }
            }

            const hit = getShapeAtPosition(world.x, world.y, this.shapes, this.viewport.scale);

            if (hit) {
                if (this.editingGroupId && !hit.groupIds?.includes(this.editingGroupId)) {
                    this.editingGroupId = null;
                }

                const targetIds = this.resolveSelectionGroupIds(hit);

                if (e.shiftKey) {
                    const allIn = targetIds.every((id) => this.selectedIds.has(id));
                    if (allIn) targetIds.forEach((id) => this.selectedIds.delete(id));
                    else targetIds.forEach((id) => this.selectedIds.add(id));
                    this.action = "none";
                } else {
                    this.selectedIds = new Set(targetIds);
                    const unlockedTargets = this.getSelectedShapes().filter((s) => !s.locked);
                    if (unlockedTargets.length > 0) {
                        this.action = "moving";
                        this.captureActionSnapshot(unlockedTargets);
                    } else {
                        this.action = "none";
                    }
                }
                this.notifySelectionChange();
                this.render();
                return;
            }

            this.editingGroupId = null;
            if (!e.shiftKey) {
                this.clearSelection();
                this.marqueeBaseSelection.clear();
            } else {
                this.marqueeBaseSelection = new Set(this.selectedIds);
            }
            this.action = "marquee";
            this.marqueeBox = { minX: world.x, maxX: world.x, minY: world.y, maxY: world.y };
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
            if (hit && !hit.locked && !this.erasingIds.has(hit.id)) {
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
                    payload: { x: world.x, y: world.y, viewport: this.getViewportSync() },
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
            const checkedGroups = new Set<string>();

            for (const s of this.shapes) {
                const gid = getOutermostGroupId(s);
                if (gid && gid !== this.editingGroupId) {
                    if (checkedGroups.has(gid)) continue;
                    checkedGroups.add(gid);
                    const members = this.shapes.filter((m) => m.groupIds?.includes(gid));
                    const gBounds = getCombinedBounds(members);
                    if (
                        gBounds &&
                        gBounds.minX >= this.marqueeBox.minX &&
                        gBounds.maxX <= this.marqueeBox.maxX &&
                        gBounds.minY >= this.marqueeBox.minY &&
                        gBounds.maxY <= this.marqueeBox.maxY
                    ) {
                        members.forEach((m) => matched.add(m.id));
                    }
                } else if (isShapeContainedInBox(s, this.marqueeBox)) {
                    matched.add(s.id);
                }
            }
            this.selectedIds = matched;
            this.emitPresence({ marqueeBox: this.marqueeBox, selectedIds: Array.from(matched) });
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

            const movable = this.getSelectedShapes().filter((s) => !s.locked);
            for (const s of movable) translateShape(s, dx, dy);
            this.render();
            this.emitThrottledMoves(movable);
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
            const selected = this.getSelectedShapes().filter((s) => !s.locked);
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
            this.emitPresence({ marqueeBox: null, selectedIds: Array.from(this.selectedIds) });
            this.notifySelectionChange();
            this.render();
            return;
        }

        if (this.action === "erasing") {
            this.action = "none";
            if (this.erasingIds.size > 0) {
                const removed = this.shapes
                    .filter((s) => this.erasingIds.has(s.id) && !s.locked)
                    .map((s) => structuredClone(s));
                const idsToDelete = removed.map((s) => s.id);

                this.shapes = this.shapes.filter((s) => !this.erasingIds.has(s.id) || s.locked);
                this.erasingIds.clear();
                if (removed.length > 0) this.pushHistory({ type: "delete", shapes: removed });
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
                const updated = this.getSelectedShapes().filter((s) =>
                    this.actionSnapshot.has(s.id)
                );
                const before = Array.from(this.actionSnapshot.values());
                const after = updated.map((s) => structuredClone(s));
                if (updated.length > 0) {
                    this.pushHistory({ type: "update", before, after });
                    this.emitCommittedUpdates(updated);
                }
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
            JSON.stringify({ type: "draw", opId: crypto.randomUUID(), payload: { shape } })
        );
    };

    private computeDrawEndpoints(
        rawEndX: number,
        rawEndY: number,
        shiftKey: boolean,
        altKey: boolean
    ) {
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
        for (const s of shapes) this.actionSnapshot.set(s.id, structuredClone(s));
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
        if (this.tool === "hand" || this.isSpacePressed) this.canvas.style.cursor = "grab";
        else if (this.isReadOnly || this.tool === "selection") this.canvas.style.cursor = "default";
        else if (this.tool === "text") this.canvas.style.cursor = "text";
        else if (this.tool === "eraser") this.canvas.style.cursor = "cell";
        else this.canvas.style.cursor = "crosshair";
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
        const anyLocked = selected.some((s) => s.locked);
        const allLocked = selected.length > 0 && selected.every((s) => s.locked);

        if (selected.length === 1) {
            const only = selected[0]!;
            const ub = getUnrotatedShapeBounds(only);
            const cx = (ub.minX + ub.maxX) / 2;
            const cy = (ub.minY + ub.maxY) / 2;
            const angle = only.angle ?? 0;
            const local = rotatePoint(worldX, worldY, cx, cy, -angle);

            if (!anyLocked) {
                if (isPointOnRotationHandle(local.x, local.y, ub, this.viewport.scale)) {
                    this.canvas.style.cursor = "grab";
                    return;
                }
                const handle = getResizeHandleAtPosition(
                    local.x,
                    local.y,
                    ub,
                    this.viewport.scale
                );
                if (handle) {
                    this.canvas.style.cursor = getCursorForHandle(handle, angle);
                    return;
                }
            }
            if (isPointInSelectionBox(local.x, local.y, ub, this.viewport.scale)) {
                this.canvas.style.cursor = allLocked ? "default" : "move";
                return;
            }
        } else if (selected.length > 1) {
            const selectionBounds = getCombinedBounds(selected);
            if (selectionBounds) {
                if (!anyLocked) {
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
                }
                if (
                    isPointInSelectionBox(
                        worldX,
                        worldY,
                        selectionBounds,
                        this.viewport.scale
                    )
                ) {
                    this.canvas.style.cursor = allLocked ? "default" : "move";
                    return;
                }
            }
        }

        const hit = getShapeAtPosition(worldX, worldY, this.shapes, this.viewport.scale);
        this.canvas.style.cursor = hit && !hit.locked ? "move" : "default";
    }
}