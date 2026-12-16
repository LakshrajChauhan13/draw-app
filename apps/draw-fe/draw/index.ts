import { ShapeType } from "@/app/component/Canvas";
import {
    BoundingBox,
    doesShapeIntersectBox,
    getCombinedBounds,
    getResizeHandleAtPosition,
    getShapeAtPosition,
    getShapeBounds,
    HANDLE_SIZE,
    ResizeHandle,
    SELECTION_PADDING,
} from "@/utils/hitDetection";
import { SendMessage } from "react-use-websocket";

export type StrokeStyle = "solid" | "dashed" | "dotted";

export type Point = { x: number; y: number };

type EraserTrailPoint = { x: number; y: number; time: number };

type BaseShape = {
    id: string;
    strokeColor?: string;
    backgroundColor?: string;
    strokeWidth?: number;
    strokeStyle?: StrokeStyle;
    opacity?: number;
};

export type Shapes =
    | (BaseShape & {
          type: "rect";
          startX: number;
          startY: number;
          width: number;
          height: number;
      })
    | (BaseShape & {
          type: "circle";
          startX: number;
          startY: number;
          endX: number;
          endY: number;
      })
    | (BaseShape & {
          type: "diamond";
          startX: number;
          startY: number;
          endX: number;
          endY: number;
      })
    | (BaseShape & {
          type: "line";
          startX: number;
          startY: number;
          endX: number;
          endY: number;
      })
    | (BaseShape & {
          type: "arrow";
          startX: number;
          startY: number;
          endX: number;
          endY: number;
      })
    | (BaseShape & {
          type: "triangle";
          startX: number;
          startY: number;
          endX: number;
          endY: number;
      })
    | (BaseShape & {
          type: "freedraw";
          points: Point[];
      })
    | (BaseShape & {
          type: "text";
          startX: number;
          startY: number;
          width: number;
          height: number;
          text: string;
          fontSize?: number;
      });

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
    color: string;
}

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 5;
const MOVE_THROTTLE_MS = 30;
const DEFAULT_FONT_SIZE = 20;
const MIN_FONT_SIZE = 10;
const MAX_FONT_SIZE = 200;
const FONT_STEP = 2;
const ERASER_TRAIL_LIFETIME_MS = 180;
const FONT_FAMILY = "ui-sans-serif, system-ui, -apple-system, sans-serif";

export class CanvasEngine {
    private canvas: HTMLCanvasElement;
    private ctx: CanvasRenderingContext2D;
    private sendMessage: SendMessage;
    private shapes: Shapes[];
    private tool: ShapeType;
    private isReadOnly: boolean;
    private onZoomChange?: (scale: number) => void;
    private onRequestTextEdit?: (req: TextEditRequest) => void;
    private onToolChange?: (tool: ShapeType) => void;

    // Viewport & HiDPI state
    private viewport: Viewport = { offsetX: 0, offsetY: 0, scale: 1 };
    private dpr = 1;

    // Interaction state
    private clicked = false;
    private hasMoved = false;
    private action:
        | "none"
        | "panning"
        | "moving"
        | "resizing"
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

    // Multi-selection, resize, marquee, freedraw, eraser trail, text state
    private selectedIds: Set<string> = new Set();
    private actionSnapshot: Map<string, Shapes> = new Map();
    private activeHandle: ResizeHandle | null = null;
    private marqueeBox: BoundingBox | null = null;
    private currentFreedrawPoints: Point[] = [];
    private erasingIds: Set<string> = new Set();
    private eraserTrail: EraserTrailPoint[] = [];
    private eraserRafId: number | null = null;
    private editingTextId: string | null = null;

    // Preview & throttling
    private localPreview: Shapes | null = null;
    private collaboratorPreview: Shapes | null = null;
    private lastMoveEmit = 0;
    private lastPreviewEmit = 0;

    constructor(
        canvas: HTMLCanvasElement,
        sendMessage: SendMessage,
        existingShapes: Shapes[],
        initialTool: ShapeType,
        isReadOnly: boolean,
        callbacks?: {
            onZoomChange?: (scale: number) => void;
            onRequestTextEdit?: (req: TextEditRequest) => void;
            onToolChange?: (tool: ShapeType) => void;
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
        this.tool = initialTool;
        this.isReadOnly = isReadOnly;
        this.onZoomChange = callbacks?.onZoomChange;
        this.onRequestTextEdit = callbacks?.onRequestTextEdit;
        this.onToolChange = callbacks?.onToolChange;

        this.handleResize();
        this.attachListeners();
        this.updateCursor();
        this.render();
    }

    // --- PUBLIC API (called by Canvas.tsx) ---

    public setTool(tool: ShapeType) {
        this.tool = tool;
        if (tool !== "selection") {
            this.selectedIds.clear();
            this.render();
        }
        this.updateCursor();
    }

    public setReadOnly(isReadOnly: boolean) {
        this.isReadOnly = isReadOnly;
        if (isReadOnly) {
            this.selectedIds.clear();
            this.action = "none";
            this.erasingIds.clear();
            this.eraserTrail = [];
            this.render();
        }
        this.updateCursor();
    }

    public commitTextEdit(
        shapeId: string | null,
        rawText: string,
        worldX: number,
        worldY: number,
        fontSize: number
    ) {
        this.editingTextId = null;
        const trimmed = rawText.trimEnd();

        if (shapeId) {
            const idx = this.shapes.findIndex((s) => s.id === shapeId);
            if (idx === -1) {
                this.render();
                return;
            }

            if (!trimmed.trim()) {
                this.shapes.splice(idx, 1);
                this.selectedIds.delete(shapeId);
                this.render();
                this.sendMessage(
                    JSON.stringify({
                        type: "delete-shape",
                        payload: { shapeId },
                    })
                );
                return;
            }

            const existing = this.shapes[idx];
            if (existing.type === "text") {
                const { width, height } = measureTextBounds(this.ctx, trimmed, fontSize);
                existing.text = trimmed;
                existing.fontSize = fontSize;
                existing.width = width;
                existing.height = height;
                this.render();
                this.sendMessage(
                    JSON.stringify({
                        type: "update-shape",
                        payload: { shape: existing },
                    })
                );
            }
            return;
        }

        if (!trimmed.trim()) {
            this.render();
            return;
        }

        const { width, height } = measureTextBounds(this.ctx, trimmed, fontSize);
        const newShape: Shapes = {
            id: crypto.randomUUID(),
            type: "text",
            startX: worldX,
            startY: worldY,
            width,
            height,
            text: trimmed,
            fontSize,
            strokeColor: "#ffffff",
            opacity: 1,
        };

        this.shapes.push(newShape);
        this.render();
        this.sendMessage(
            JSON.stringify({
                type: "draw",
                payload: { shape: newShape },
            })
        );
    }

    public addRemoteShape(shape: Shapes) {
        this.shapes.push(shape);
        this.render();
    }

    public updateRemoteShape(updatedShape: Shapes) {
        const idx = this.shapes.findIndex((s) => s.id === updatedShape.id);
        if (idx !== -1) {
            this.shapes[idx] = updatedShape;
            this.render();
        }
    }

    public deleteRemoteShape(shapeId: string) {
        const idx = this.shapes.findIndex((s) => s.id === shapeId);
        if (idx !== -1) {
            this.shapes.splice(idx, 1);
            this.selectedIds.delete(shapeId);
            this.render();
        }
    }

    public setCollaboratorPreview(shape: Shapes | null) {
        this.collaboratorPreview = shape;
        this.render();
    }

    public zoomIn() {
        this.zoomAtPoint(
            window.innerWidth / 2,
            window.innerHeight / 2,
            this.viewport.scale * 1.15
        );
    }

    public zoomOut() {
        this.zoomAtPoint(
            window.innerWidth / 2,
            window.innerHeight / 2,
            this.viewport.scale / 1.15
        );
    }

    public resetZoom() {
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

        if (e.ctrlKey || e.metaKey) {
            const rect = this.canvas.getBoundingClientRect();
            const mouseX = e.clientX - rect.left;
            const mouseY = e.clientY - rect.top;
            const zoomFactor = e.deltaY < 0 ? 1.08 : 0.92;
            this.zoomAtPoint(mouseX, mouseY, this.viewport.scale * zoomFactor);
        } else {
            this.viewport.offsetX -= e.deltaX;
            this.viewport.offsetY -= e.deltaY;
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

    // Cancels any in-progress action (drawing, erasing, moving, resizing, marquee)
    private cancelCurrentAction() {
        if (this.action === "drawing") {
            this.localPreview = null;
            this.currentFreedrawPoints = [];
            this.sendMessage(JSON.stringify({ type: "clear-preview" }));
        } else if (this.action === "erasing") {
            // Abort erasing without deleting any muted shapes
            this.erasingIds.clear();
            this.eraserTrail = [];
        } else if (this.action === "moving" || this.action === "resizing") {
            // Revert shapes back to their pre-drag/pre-resize coordinates
            for (const [id, snapshot] of this.actionSnapshot.entries()) {
                const idx = this.shapes.findIndex((s) => s.id === id);
                if (idx !== -1) {
                    this.shapes[idx] = snapshot;
                    this.sendMessage(
                        JSON.stringify({
                            type: "shape-moving",
                            payload: { shape: snapshot },
                        })
                    );
                }
            }
            this.actionSnapshot.clear();
            this.activeHandle = null;
        } else if (this.action === "marquee") {
            this.marqueeBox = null;
        }

        this.clicked = false;
        this.hasMoved = false;
        this.action = "none";
        this.switchToSelectionTool();
        this.render();
    }

    private onKeyDown = (e: KeyboardEvent) => {
        if (
            e.target instanceof HTMLInputElement ||
            e.target instanceof HTMLTextAreaElement
        ) {
            return;
        }

        // Hold Space to pan
        if (e.code === "Space" && !this.isSpacePressed) {
            e.preventDefault();
            this.isSpacePressed = true;
            this.updateCursor();
            return;
        }

        // ESC: Cancel active execution OR deselect & return to default selection tool
        if (e.key === "Escape") {
            e.preventDefault();
            if (this.action !== "none") {
                this.cancelCurrentAction();
            } else {
                this.selectedIds.clear();
                this.switchToSelectionTool();
                this.render();
            }
            return;
        }

        // Ctrl/Cmd + 0 resets zoom to 100%
        if ((e.ctrlKey || e.metaKey) && e.key === "0") {
            e.preventDefault();
            this.resetZoom();
            return;
        }

        // Ctrl/Cmd + A selects all shapes
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a" && !this.isReadOnly) {
            e.preventDefault();
            this.switchToSelectionTool();
            this.selectedIds = new Set(this.shapes.map((s) => s.id));
            this.render();
            return;
        }

        // Ctrl/Cmd + Shift + '+' or '-' scales font size of selected text shape(s)
        if ((e.ctrlKey || e.metaKey) && e.shiftKey && !this.isReadOnly && this.selectedIds.size > 0) {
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
                    const delta = isIncrease ? FONT_STEP : -FONT_STEP;
                    for (const textShape of selectedTexts) {
                        const nextSize = Math.max(
                            MIN_FONT_SIZE,
                            Math.min(MAX_FONT_SIZE, (textShape.fontSize ?? DEFAULT_FONT_SIZE) + delta)
                        );
                        textShape.fontSize = nextSize;
                        const { width, height } = measureTextBounds(
                            this.ctx,
                            textShape.text,
                            nextSize
                        );
                        textShape.width = width;
                        textShape.height = height;

                        this.sendMessage(
                            JSON.stringify({
                                type: "update-shape",
                                payload: { shape: textShape },
                            })
                        );
                    }
                    this.render();
                    return;
                }
            }
        }

        // Arrow keys nudge selected shape(s) (1px, or 10px with Shift)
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

            for (const s of this.getSelectedShapes()) {
                translateShape(s, dx, dy);
                this.sendMessage(
                    JSON.stringify({
                        type: "update-shape",
                        payload: { shape: s },
                    })
                );
            }
            this.render();
            return;
        }

        // Delete / Backspace deletes all selected shapes
        if (
            (e.key === "Delete" || e.key === "Backspace") &&
            this.selectedIds.size > 0 &&
            !this.isReadOnly
        ) {
            e.preventDefault();
            const idsToDelete = Array.from(this.selectedIds);
            this.shapes = this.shapes.filter((s) => !this.selectedIds.has(s.id));
            this.selectedIds.clear();
            this.render();

            for (const shapeId of idsToDelete) {
                this.sendMessage(
                    JSON.stringify({
                        type: "delete-shape",
                        payload: { shapeId },
                    })
                );
            }
        }
    };

    private onKeyUp = (e: KeyboardEvent) => {
        if (e.code === "Space") {
            this.isSpacePressed = false;
            this.updateCursor();
        }
    };

    // Double-click anywhere starts a text box (or re-edits if clicking existing text)
    private onDoubleClick = (e: MouseEvent) => {
        if (this.isReadOnly) return;

        const world = this.screenToWorld(e.clientX, e.clientY);
        const hit = getShapeAtPosition(world.x, world.y, this.shapes, this.viewport.scale);

        if (hit && hit.type === "text") {
            this.editingTextId = hit.id;
            this.selectedIds.clear();
            this.render();

            const screen = this.worldToScreen(hit.startX, hit.startY);
            this.onRequestTextEdit?.({
                shapeId: hit.id,
                worldX: hit.startX,
                worldY: hit.startY,
                screenX: screen.x,
                screenY: screen.y,
                initialText: hit.text,
                fontSize: hit.fontSize ?? DEFAULT_FONT_SIZE,
                color: hit.strokeColor ?? "#ffffff",
            });
            return;
        }

        // Double-click anywhere else opens a brand-new inline text box at cursor
        this.selectedIds.clear();
        this.render();
        const screen = this.worldToScreen(world.x, world.y);
        this.onRequestTextEdit?.({
            shapeId: null,
            worldX: world.x,
            worldY: world.y,
            screenX: screen.x,
            screenY: screen.y,
            initialText: "",
            fontSize: DEFAULT_FONT_SIZE,
            color: "#ffffff",
        });
    };

    private onPointerDown = (e: PointerEvent) => {
        this.lastClientX = e.clientX;
        this.lastClientY = e.clientY;
        this.hasMoved = false;

        // Panning works even in read-only mode
        if (this.tool === "hand" || this.isSpacePressed || e.button === 1) {
            e.preventDefault();
            this.clicked = true;
            this.action = "panning";
            this.canvas.style.cursor = "grabbing";
            return;
        }

        if (this.isReadOnly) return;

        const world = this.screenToWorld(e.clientX, e.clientY);
        this.startX = world.x;
        this.startY = world.y;
        this.lastWorldX = world.x;
        this.lastWorldY = world.y;

        // --- TEXT TOOL ---
        if (this.tool === "text") {
            e.preventDefault();
            this.selectedIds.clear();
            this.render();

            const screen = this.worldToScreen(world.x, world.y);
            this.onRequestTextEdit?.({
                shapeId: null,
                worldX: world.x,
                worldY: world.y,
                screenX: screen.x,
                screenY: screen.y,
                initialText: "",
                fontSize: DEFAULT_FONT_SIZE,
                color: "#ffffff",
            });
            return;
        }

        this.clicked = true;

        // --- ERASER TOOL ---
        if (this.tool === "eraser") {
            this.selectedIds.clear();
            this.action = "erasing";
            this.erasingIds.clear();
            this.eraserTrail = [{ x: world.x, y: world.y, time: performance.now() }];
            this.startEraserTrailLoop();

            const hit = getShapeAtPosition(world.x, world.y, this.shapes, this.viewport.scale);
            if (hit) {
                this.erasingIds.add(hit.id);
            }
            this.render();
            return;
        }

        // --- SELECTION TOOL (Excalidraw multi-select + marquee + resize) ---
        if (this.tool === "selection") {
            const selected = this.getSelectedShapes();

            // 1. Check resize handles when a single shape is selected
            if (selected.length === 1) {
                const handle = getResizeHandleAtPosition(
                    world.x,
                    world.y,
                    selected[0],
                    this.viewport.scale
                );
                if (handle) {
                    this.action = "resizing";
                    this.activeHandle = handle;
                    this.captureActionSnapshot(selected);
                    return;
                }
            }

            // 2. Check if user clicked on a shape
            const hit = getShapeAtPosition(
                world.x,
                world.y,
                this.shapes,
                this.viewport.scale
            );

            if (hit) {
                if (e.shiftKey) {
                    // Shift+Click toggles shape in multi-selection
                    if (this.selectedIds.has(hit.id)) {
                        this.selectedIds.delete(hit.id);
                    } else {
                        this.selectedIds.add(hit.id);
                    }
                    this.action = "none";
                } else {
                    if (!this.selectedIds.has(hit.id)) {
                        this.selectedIds = new Set([hit.id]);
                    }
                    this.action = "moving";
                    this.captureActionSnapshot(this.getSelectedShapes());
                }
                this.render();
                return;
            }

            // 3. Clicked empty canvas -> start marquee drag-selection box
            if (!e.shiftKey) {
                this.selectedIds.clear();
            }
            this.action = "marquee";
            this.marqueeBox = {
                minX: world.x,
                maxX: world.x,
                minY: world.y,
                maxY: world.y,
            };
            this.render();
            return;
        }

        // --- DRAWING TOOLS ---
        this.selectedIds.clear();
        this.action = "drawing";

        if (this.tool === "freedraw") {
            this.currentFreedrawPoints = [{ x: world.x, y: world.y }];
        }
    };

    private onPointerMove = (e: PointerEvent) => {
        if (this.clicked && this.action === "panning") {
            const dx = e.clientX - this.lastClientX;
            const dy = e.clientY - this.lastClientY;
            this.lastClientX = e.clientX;
            this.lastClientY = e.clientY;

            this.viewport.offsetX += dx;
            this.viewport.offsetY += dy;
            this.render();
            return;
        }

        const world = this.screenToWorld(e.clientX, e.clientY);

        if (!this.clicked) {
            this.updateHoverCursor(world.x, world.y);
            return;
        }

        if (this.isReadOnly) return;

        // --- ERASING WITH FADING SHADOW TRAIL ---
        if (this.action === "erasing") {
            this.eraserTrail.push({ x: world.x, y: world.y, time: performance.now() });
            this.startEraserTrailLoop();

            const hit = getShapeAtPosition(world.x, world.y, this.shapes, this.viewport.scale);
            if (hit && !this.erasingIds.has(hit.id)) {
                this.erasingIds.add(hit.id);
            }
            this.render();
            return;
        }

        // --- MARQUEE MULTI-SELECT ---
        if (this.action === "marquee") {
            this.marqueeBox = {
                minX: Math.min(this.startX, world.x),
                maxX: Math.max(this.startX, world.x),
                minY: Math.min(this.startY, world.y),
                maxY: Math.max(this.startY, world.y),
            };
            const matched = new Set<string>();
            for (const s of this.shapes) {
                if (doesShapeIntersectBox(s, this.marqueeBox)) {
                    matched.add(s.id);
                }
            }
            this.selectedIds = matched;
            this.render();
            return;
        }

        // --- MOVING (single or multi-select) ---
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

        // --- RESIZING ---
        if (this.action === "resizing" && this.selectedIds.size === 1 && this.activeHandle) {
            const target = this.getSelectedShapes()[0];
            if (!target) return;

            this.hasMoved = true;
            resizeShape(this.ctx, target, this.activeHandle, world.x, world.y);
            this.render();
            this.emitThrottledMoves([target]);
            return;
        }

        // --- DRAWING PREVIEW ---
        if (this.action === "drawing") {
            if (this.tool === "freedraw") {
                const lastPt = this.currentFreedrawPoints[this.currentFreedrawPoints.length - 1];
                const minDist = 2 / this.viewport.scale;
                if (!lastPt || Math.hypot(world.x - lastPt.x, world.y - lastPt.y) >= minDist) {
                    this.currentFreedrawPoints.push({ x: world.x, y: world.y });
                }
            }

            const preview = this.buildShape("preview", world.x, world.y);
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

        // --- FINISH MARQUEE ---
        if (this.action === "marquee") {
            this.action = "none";
            this.marqueeBox = null;
            this.render();
            return;
        }

        // --- FINISH ERASING ---
        if (this.action === "erasing") {
            this.action = "none";
            if (this.erasingIds.size > 0) {
                const idsToDelete = Array.from(this.erasingIds);
                this.shapes = this.shapes.filter((s) => !this.erasingIds.has(s.id));
                this.erasingIds.clear();
                this.render();

                for (const shapeId of idsToDelete) {
                    this.sendMessage(
                        JSON.stringify({
                            type: "delete-shape",
                            payload: { shapeId },
                        })
                    );
                }
            }
            return;
        }

        // --- FINISH MOVING / RESIZING ---
        if (this.action === "moving" || this.action === "resizing") {
            if (this.hasMoved) {
                for (const s of this.getSelectedShapes()) {
                    this.sendMessage(
                        JSON.stringify({
                            type: "update-shape",
                            payload: { shape: s },
                        })
                    );
                }
            }
            this.actionSnapshot.clear();
            this.action = "none";
            this.activeHandle = null;
            this.hasMoved = false;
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

        const shape = this.buildShape(crypto.randomUUID(), world.x, world.y);
        this.currentFreedrawPoints = [];
        if (!shape) return;

        this.shapes.push(shape);
        this.sendMessage(JSON.stringify({ type: "clear-preview" }));
        this.render();
        this.sendMessage(
            JSON.stringify({
                type: "draw",
                payload: { shape },
            })
        );
    };

    // --- HELPERS ---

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
            this.render();

            if (this.eraserTrail.length > 0 || this.action === "erasing") {
                this.eraserRafId = requestAnimationFrame(tick);
            } else {
                this.eraserRafId = null;
            }
        };

        this.eraserRafId = requestAnimationFrame(tick);
    }

    private emitThrottledMoves(shapes: Shapes[]) {
        const now = Date.now();
        if (now - this.lastMoveEmit >= MOVE_THROTTLE_MS) {
            this.lastMoveEmit = now;
            for (const shape of shapes) {
                this.sendMessage(
                    JSON.stringify({
                        type: "shape-moving",
                        payload: { shape },
                    })
                );
            }
        }
    }

    private emitThrottledPreview(previewShape: Shapes) {
        const now = Date.now();
        if (now - this.lastPreviewEmit >= MOVE_THROTTLE_MS) {
            this.lastPreviewEmit = now;
            this.sendMessage(
                JSON.stringify({
                    type: "draw-preview",
                    payload: { previewShape },
                })
            );
        }
    }

    private buildShape(id: string, endX: number, endY: number): Shapes | null {
        const base: BaseShape = {
            id,
            strokeColor: "#ffffff",
            backgroundColor: "transparent",
            strokeWidth: 1.5,
            strokeStyle: "solid",
            opacity: 1,
        };

        switch (this.tool) {
            case "rect":
                return {
                    ...base,
                    type: "rect",
                    startX: this.startX,
                    startY: this.startY,
                    width: endX - this.startX,
                    height: endY - this.startY,
                };
            case "circle":
                return { ...base, type: "circle", startX: this.startX, startY: this.startY, endX, endY };
            case "diamond":
                return { ...base, type: "diamond", startX: this.startX, startY: this.startY, endX, endY };
            case "line":
                return { ...base, type: "line", startX: this.startX, startY: this.startY, endX, endY };
            case "arrow":
                return { ...base, type: "arrow", startX: this.startX, startY: this.startY, endX, endY };
            case "triangle":
                return { ...base, type: "triangle", startX: this.startX, startY: this.startY, endX, endY };
            case "freedraw":
                return {
                    ...base,
                    type: "freedraw",
                    points: this.currentFreedrawPoints.map((p) => ({ ...p })),
                };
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
            const handle = getResizeHandleAtPosition(
                worldX,
                worldY,
                selected[0],
                this.viewport.scale
            );
            if (handle === "nw" || handle === "se") {
                this.canvas.style.cursor = "nwse-resize";
                return;
            }
            if (handle === "ne" || handle === "sw") {
                this.canvas.style.cursor = "nesw-resize";
                return;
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

        // 1. Paint full-screen background in CSS pixel space scaled by DPR
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
        ctx.fillStyle = "#000000";
        ctx.fillRect(0, 0, window.innerWidth, window.innerHeight);

        // 2. Apply infinite canvas camera transform
        ctx.setTransform(scale * dpr, 0, 0, scale * dpr, offsetX * dpr, offsetY * dpr);

        // 3. Draw committed shapes (erased items are muted, NOT red)
        for (const shape of this.shapes) {
            if (shape.id === this.editingTextId) continue;
            const isMarkedForErase = this.erasingIds.has(shape.id);
            drawShape(ctx, shape, isMarkedForErase);
        }

        // 4. Draw Excalidraw-style selection box (single or multi-select)
        const selected = this.getSelectedShapes().filter((s) => s.id !== this.editingTextId);
        if (selected.length > 0) {
            const padding = SELECTION_PADDING / scale;
            const handleSize = HANDLE_SIZE / scale;

            ctx.save();
            ctx.strokeStyle = "#3b82f6";
            ctx.lineWidth = 1.5 / scale;

            if (selected.length === 1) {
                const { minX, maxX, minY, maxY } = getShapeBounds(selected[0]);
                const left = minX - padding;
                const top = minY - padding;
                const boxW = maxX - minX + padding * 2;
                const boxH = maxY - minY + padding * 2;

                ctx.strokeRect(left, top, boxW, boxH);

                const corners = [
                    [left, top],
                    [left + boxW, top],
                    [left, top + boxH],
                    [left + boxW, top + boxH],
                ];

                ctx.fillStyle = "#ffffff";
                for (const [cx, cy] of corners) {
                    ctx.fillRect(cx - handleSize / 2, cy - handleSize / 2, handleSize, handleSize);
                    ctx.strokeRect(cx - handleSize / 2, cy - handleSize / 2, handleSize, handleSize);
                }
            } else {
                // Individual subtle outlines + combined outer bounding box
                ctx.setLineDash([4 / scale, 4 / scale]);
                ctx.strokeStyle = "rgba(59, 130, 246, 0.55)";
                for (const s of selected) {
                    const b = getShapeBounds(s);
                    ctx.strokeRect(
                        b.minX - padding / 2,
                        b.minY - padding / 2,
                        b.maxX - b.minX + padding,
                        b.maxY - b.minY + padding
                    );
                }

                const combined = getCombinedBounds(selected);
                if (combined) {
                    ctx.setLineDash([]);
                    ctx.strokeStyle = "#3b82f6";
                    ctx.strokeRect(
                        combined.minX - padding,
                        combined.minY - padding,
                        combined.maxX - combined.minX + padding * 2,
                        combined.maxY - combined.minY + padding * 2
                    );
                }
            }
            ctx.restore();
        }

        // 5. Draw marquee drag-selection box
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

        // 6. Draw live preview (local or collaborator)
        const preview = this.localPreview || this.collaboratorPreview;
        if (preview) {
            ctx.save();
            ctx.strokeStyle =
                preview.type === "freedraw" ? "#ffffff" : "rgba(59, 130, 246, 0.85)";
            ctx.lineWidth =
                (preview.strokeWidth ?? 1.5) / (preview.type === "freedraw" ? 1 : scale);
            if (preview.type !== "freedraw") {
                ctx.setLineDash([6 / scale, 6 / scale]);
            }
            drawShapeGeometry(ctx, preview, false);
            ctx.restore();
        }

        // 7. Draw Excalidraw-style fading eraser trail shadow
        if (this.eraserTrail.length > 1) {
            const now = performance.now();
            ctx.save();
            ctx.lineCap = "round";
            ctx.lineJoin = "round";

            for (let i = 1; i < this.eraserTrail.length; i++) {
                const p0 = this.eraserTrail[i - 1];
                const p1 = this.eraserTrail[i];
                const age = now - p1.time;
                const life = Math.max(0, 1 - age / ERASER_TRAIL_LIFETIME_MS);
                if (life <= 0) continue;

                const progress = i / this.eraserTrail.length;
                ctx.beginPath();
                ctx.moveTo(p0.x, p0.y);
                ctx.lineTo(p1.x, p1.y);
                ctx.strokeStyle = `rgba(200, 200, 210, ${(life * 0.45).toFixed(3)})`;
                ctx.lineWidth = (2 + progress * 10) / scale;
                ctx.stroke();
            }
            ctx.restore();
        }

        ctx.setTransform(1, 0, 0, 1, 0, 0);
    }
}

// --- RENDERING & GEOMETRY HELPERS ---

function drawShape(ctx: CanvasRenderingContext2D, shape: Shapes, isMarkedForErase: boolean) {
    ctx.save();
    // Muted visibility (original color at 25% opacity) when queued for deletion
    ctx.globalAlpha = isMarkedForErase ? 0.25 : (shape.opacity ?? 1);
    ctx.strokeStyle = shape.strokeColor ?? "#ffffff";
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
        ctx.fillStyle = shape.backgroundColor!;
    }

    drawShapeGeometry(ctx, shape, hasFill);
    ctx.restore();
}

function drawShapeGeometry(ctx: CanvasRenderingContext2D, shape: Shapes, hasFill: boolean) {
    switch (shape.type) {
        case "rect": {
            if (hasFill) ctx.fillRect(shape.startX, shape.startY, shape.width, shape.height);
            ctx.strokeRect(shape.startX, shape.startY, shape.width, shape.height);
            break;
        }
        case "circle": {
            const centreX = (shape.startX + shape.endX) / 2;
            const centreY = (shape.startY + shape.endY) / 2;
            const radiusX = Math.abs(shape.endX - shape.startX) / 2;
            const radiusY = Math.abs(shape.endY - shape.startY) / 2;

            ctx.beginPath();
            ctx.ellipse(centreX, centreY, radiusX, radiusY, 0, 0, Math.PI * 2);
            if (hasFill) ctx.fill();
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
            if (hasFill) ctx.fill();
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
            drawTrianglePath(ctx, shape.startX, shape.startY, shape.endX, shape.endY, hasFill);
            break;
        }
        case "freedraw": {
            const pts = shape.points;
            if (pts.length === 0) break;

            ctx.beginPath();
            ctx.moveTo(pts[0].x, pts[0].y);

            if (pts.length === 1) {
                ctx.lineTo(pts[0].x + 0.1, pts[0].y + 0.1);
            } else {
                for (let i = 1; i < pts.length - 1; i++) {
                    const midX = (pts[i].x + pts[i + 1].x) / 2;
                    const midY = (pts[i].y + pts[i + 1].y) / 2;
                    ctx.quadraticCurveTo(pts[i].x, pts[i].y, midX, midY);
                }
                const last = pts[pts.length - 1];
                ctx.lineTo(last.x, last.y);
            }
            ctx.stroke();
            break;
        }
        case "text": {
            const fontSize = shape.fontSize ?? DEFAULT_FONT_SIZE;
            const lineHeight = fontSize * 1.25;
            ctx.font = `${fontSize}px ${FONT_FAMILY}`;
            ctx.textBaseline = "top";
            ctx.fillStyle = shape.strokeColor ?? "#ffffff";

            const lines = shape.text.split("\n");
            lines.forEach((line, idx) => {
                ctx.fillText(line, shape.startX, shape.startY + idx * lineHeight);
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

function resizeShape(
    ctx: CanvasRenderingContext2D,
    shape: Shapes,
    handle: ResizeHandle,
    mouseX: number,
    mouseY: number
) {
    const oldBounds = getShapeBounds(shape);
    let { minX, maxX, minY, maxY } = oldBounds;

    if (handle === "nw") {
        minX = mouseX;
        minY = mouseY;
    } else if (handle === "ne") {
        maxX = mouseX;
        minY = mouseY;
    } else if (handle === "sw") {
        minX = mouseX;
        maxY = mouseY;
    } else if (handle === "se") {
        maxX = mouseX;
        maxY = mouseY;
    }

    if (shape.type === "rect") {
        shape.startX = minX;
        shape.startY = minY;
        shape.width = maxX - minX;
        shape.height = maxY - minY;
        return;
    }

    if (shape.type === "text") {
        const oldH = Math.max(oldBounds.maxY - oldBounds.minY, 1);
        const newH = Math.max(Math.abs(maxY - minY), 12);
        const ratio = newH / oldH;
        const newFontSize = Math.max(
            MIN_FONT_SIZE,
            Math.min(MAX_FONT_SIZE, (shape.fontSize ?? DEFAULT_FONT_SIZE) * ratio)
        );

        const { width, height } = measureTextBounds(ctx, shape.text, newFontSize);
        shape.fontSize = newFontSize;
        shape.startX = Math.min(minX, maxX);
        shape.startY = Math.min(minY, maxY);
        shape.width = width;
        shape.height = height;
        return;
    }

    if (shape.type === "freedraw") {
        const oldW = oldBounds.maxX - oldBounds.minX;
        const oldH = oldBounds.maxY - oldBounds.minY;
        if (oldW === 0 || oldH === 0) return;

        const newW = maxX - minX;
        const newH = maxY - minY;
        for (const p of shape.points) {
            p.x = minX + ((p.x - oldBounds.minX) / oldW) * newW;
            p.y = minY + ((p.y - oldBounds.minY) / oldH) * newH;
        }
        return;
    }

    shape.startX = minX;
    shape.startY = minY;
    shape.endX = maxX;
    shape.endY = maxY;
}

function measureTextBounds(ctx: CanvasRenderingContext2D, text: string, fontSize: number) {
    ctx.save();
    ctx.font = `${fontSize}px ${FONT_FAMILY}`;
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
    hasFill: boolean
) {
    const topX = (startX + endX) / 2;
    const topY = startY;

    ctx.beginPath();
    ctx.moveTo(topX, topY);
    ctx.lineTo(endX, endY);
    ctx.lineTo(startX, endY);
    ctx.closePath();
    if (hasFill) ctx.fill();
    ctx.stroke();
}