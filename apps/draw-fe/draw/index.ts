import { ShapeType } from "@/app/component/Canvas";
import {
    getResizeHandleAtPosition,
    getShapeAtPosition,
    getShapeBounds,
    HANDLE_SIZE,
    ResizeHandle,
    SELECTION_PADDING,
} from "@/utils/hitDetection";
import { SendMessage } from "react-use-websocket";

export type StrokeStyle = "solid" | "dashed" | "dotted";

// Optional styling fields keep existing DB shapes 100% backwards-compatible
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
          type: "line";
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
      });

export interface Viewport {
    offsetX: number;
    offsetY: number;
    scale: number;
}

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 5;
const MOVE_THROTTLE_MS = 30;

export class CanvasEngine {
    private canvas: HTMLCanvasElement;
    private ctx: CanvasRenderingContext2D;
    private sendMessage: SendMessage;
    private shapes: Shapes[];
    private tool: ShapeType;
    private isReadOnly: boolean;
    private onZoomChange?: (scale: number) => void;

    // Viewport state (Infinite Canvas)
    private viewport: Viewport = { offsetX: 0, offsetY: 0, scale: 1 };

    // Interaction state
    private clicked = false;
    private action: "none" | "panning" | "moving" | "resizing" | "drawing" = "none";
    private startX = 0; // World coords
    private startY = 0; // World coords
    private lastClientX = 0; // Screen coords (for panning)
    private lastClientY = 0; // Screen coords (for panning)
    private isSpacePressed = false;

    // Selection & resize state
    private selectedShape: Shapes | null = null;
    private dragOffsetX = 0;
    private dragOffsetY = 0;
    private activeHandle: ResizeHandle | null = null;

    // Preview & throttling
    private localPreview: Shapes | null = null;
    private collaboratorPreview: Shapes | null = null;
    private lastMoveEmit = 0;

    constructor(
        canvas: HTMLCanvasElement,
        sendMessage: SendMessage,
        existingShapes: Shapes[],
        initialTool: ShapeType,
        isReadOnly: boolean,
        onZoomChange?: (scale: number) => void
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
        this.onZoomChange = onZoomChange;

        this.handleResize();
        this.attachListeners();
        this.updateCursor();
        this.render();
    }

    // --- PUBLIC API (called by Canvas.tsx) ---

    public setTool(tool: ShapeType) {
        this.tool = tool;
        if (tool !== "selection") {
            this.selectedShape = null;
            this.render();
        }
        this.updateCursor();
    }

    public setReadOnly(isReadOnly: boolean) {
        this.isReadOnly = isReadOnly;
        if (isReadOnly) {
            this.selectedShape = null;
            this.action = "none";
            this.render();
        }
        this.updateCursor();
    }

    public addRemoteShape(shape: Shapes) {
        this.shapes.push(shape);
        this.render();
    }

    public updateRemoteShape(updatedShape: Shapes) {
        const idx = this.shapes.findIndex((s) => s.id === updatedShape.id);
        if (idx !== -1) {
            this.shapes[idx] = updatedShape;
            if (this.selectedShape?.id === updatedShape.id) {
                this.selectedShape = updatedShape;
            }
            this.render();
        }
    }

    public deleteRemoteShape(shapeId: string) {
        const idx = this.shapes.findIndex((s) => s.id === shapeId);
        if (idx !== -1) {
            this.shapes.splice(idx, 1);
            if (this.selectedShape?.id === shapeId) {
                this.selectedShape = null;
            }
            this.render();
        }
    }

    public setCollaboratorPreview(shape: Shapes | null) {
        this.collaboratorPreview = shape;
        this.render();
    }

    public zoomIn() {
        this.zoomAtPoint(
            this.canvas.width / 2,
            this.canvas.height / 2,
            this.viewport.scale * 1.15
        );
    }

    public zoomOut() {
        this.zoomAtPoint(
            this.canvas.width / 2,
            this.canvas.height / 2,
            this.viewport.scale / 1.15
        );
    }

    public resetZoom() {
        this.zoomAtPoint(this.canvas.width / 2, this.canvas.height / 2, 1);
    }

    public destroy() {
        this.canvas.removeEventListener("mousedown", this.onMouseDown);
        window.removeEventListener("mousemove", this.onMouseMove);
        window.removeEventListener("mouseup", this.onMouseUp);
        this.canvas.removeEventListener("wheel", this.onWheel);
        window.removeEventListener("keydown", this.onKeyDown);
        window.removeEventListener("keyup", this.onKeyUp);
        window.removeEventListener("resize", this.handleResize);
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

    // --- EVENT LISTENERS ---

    private attachListeners() {
        this.canvas.addEventListener("mousedown", this.onMouseDown);
        window.addEventListener("mousemove", this.onMouseMove);
        window.addEventListener("mouseup", this.onMouseUp);
        // passive: false is required so e.preventDefault() blocks browser page zoom
        this.canvas.addEventListener("wheel", this.onWheel, { passive: false });
        window.addEventListener("keydown", this.onKeyDown);
        window.addEventListener("keyup", this.onKeyUp);
        window.addEventListener("resize", this.handleResize);
    }

    private handleResize = () => {
        this.canvas.width = window.innerWidth;
        this.canvas.height = window.innerHeight;
        this.render();
    };

    private onWheel = (e: WheelEvent) => {
        e.preventDefault();

        if (e.ctrlKey || e.metaKey) {
            // Pinch-to-zoom or Ctrl + Scroll: zoom towards cursor
            const rect = this.canvas.getBoundingClientRect();
            const mouseX = e.clientX - rect.left;
            const mouseY = e.clientY - rect.top;
            const zoomFactor = e.deltaY < 0 ? 1.08 : 0.92;
            this.zoomAtPoint(mouseX, mouseY, this.viewport.scale * zoomFactor);
        } else {
            // Normal scroll: pan the infinite canvas
            this.viewport.offsetX -= e.deltaX;
            this.viewport.offsetY -= e.deltaY;
            this.render();
        }
    };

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

        // Escape clears selection
        if (e.key === "Escape" && this.selectedShape) {
            this.selectedShape = null;
            this.render();
            return;
        }

        // Ctrl/Cmd + 0 resets zoom to 100%
        if ((e.ctrlKey || e.metaKey) && e.key === "0") {
            e.preventDefault();
            this.resetZoom();
            return;
        }

        // Delete / Backspace removes the selected shape
        if (
            (e.key === "Delete" || e.key === "Backspace") &&
            this.selectedShape &&
            !this.isReadOnly
        ) {
            e.preventDefault();
            const shapeId = this.selectedShape.id;
            const idx = this.shapes.findIndex((s) => s.id === shapeId);
            if (idx !== -1) {
                this.shapes.splice(idx, 1);
            }
            this.selectedShape = null;
            this.render();

            this.sendMessage(
                JSON.stringify({
                    type: "delete-shape",
                    payload: { shapeId },
                })
            );
        }
    };

    private onKeyUp = (e: KeyboardEvent) => {
        if (e.code === "Space") {
            this.isSpacePressed = false;
            this.updateCursor();
        }
    };

    private onMouseDown = (e: MouseEvent) => {
        this.clicked = true;
        this.lastClientX = e.clientX;
        this.lastClientY = e.clientY;

        // Panning works even in read-only mode (Hand tool, Space+Drag, or Middle Click)
        if (this.tool === "hand" || this.isSpacePressed || e.button === 1) {
            e.preventDefault();
            this.action = "panning";
            this.canvas.style.cursor = "grabbing";
            return;
        }

        if (this.isReadOnly) return;

        const world = this.screenToWorld(e.clientX, e.clientY);
        this.startX = world.x;
        this.startY = world.y;

        if (this.tool === "selection") {
            // 1. Check resize handles on currently selected shape first
            if (this.selectedShape) {
                const handle = getResizeHandleAtPosition(
                    world.x,
                    world.y,
                    this.selectedShape,
                    this.viewport.scale
                );
                if (handle) {
                    this.action = "resizing";
                    this.activeHandle = handle;
                    return;
                }
            }

            // 2. Otherwise check if user clicked any shape
            const hit = getShapeAtPosition(
                world.x,
                world.y,
                this.shapes,
                this.viewport.scale
            );
            if (hit) {
                this.selectedShape = hit;
                this.action = "moving";
                this.dragOffsetX = world.x - hit.startX;
                this.dragOffsetY = world.y - hit.startY;
            } else {
                this.selectedShape = null;
                this.action = "none";
            }

            this.render();
            return;
        }

        // Drawing a new shape clears active selection
        this.selectedShape = null;
        this.action = "drawing";
    };

    private onMouseMove = (e: MouseEvent) => {
        // --- PANNING ---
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

        // --- DYNAMIC HOVER CURSOR (when not dragging) ---
        if (!this.clicked) {
            this.updateHoverCursor(world.x, world.y);
            return;
        }

        if (this.isReadOnly) return;

        // --- MOVING ---
        if (this.action === "moving" && this.selectedShape) {
            const newStartX = world.x - this.dragOffsetX;
            const newStartY = world.y - this.dragOffsetY;
            const dx = newStartX - this.selectedShape.startX;
            const dy = newStartY - this.selectedShape.startY;

            this.selectedShape.startX = newStartX;
            this.selectedShape.startY = newStartY;

            if (
                this.selectedShape.type === "circle" ||
                this.selectedShape.type === "line" ||
                this.selectedShape.type === "triangle"
            ) {
                this.selectedShape.endX += dx;
                this.selectedShape.endY += dy;
            }

            this.render();
            this.emitThrottledMove(this.selectedShape);
            return;
        }

        // --- RESIZING ---
        if (this.action === "resizing" && this.selectedShape && this.activeHandle) {
            resizeShape(this.selectedShape, this.activeHandle, world.x, world.y);
            this.render();
            this.emitThrottledMove(this.selectedShape);
            return;
        }

        // --- DRAWING PREVIEW ---
        if (this.action === "drawing") {
            const preview = this.buildShape("preview", world.x, world.y);
            if (!preview) return;

            this.localPreview = preview;
            this.render();
            this.sendMessage(
                JSON.stringify({
                    type: "draw-preview",
                    payload: { previewShape: preview },
                })
            );
        }
    };

    private onMouseUp = (e: MouseEvent) => {
        if (!this.clicked) return;
        this.clicked = false;

        if (this.action === "panning") {
            this.action = "none";
            this.updateCursor();
            return;
        }

        if (this.action === "moving" || this.action === "resizing") {
            if (this.selectedShape) {
                this.sendMessage(
                    JSON.stringify({
                        type: "update-shape",
                        payload: { shape: this.selectedShape },
                    })
                );
            }
            this.action = "none";
            this.activeHandle = null;
            return;
        }

        if (this.action !== "drawing") {
            this.action = "none";
            return;
        }
        this.action = "none";
        this.localPreview = null;

        const world = this.screenToWorld(e.clientX, e.clientY);

        // Ignore accidental zero-size clicks
        if (Math.abs(world.x - this.startX) < 2 && Math.abs(world.y - this.startY) < 2) {
            this.sendMessage(JSON.stringify({ type: "clear-preview" }));
            this.render();
            return;
        }

        const shape = this.buildShape(crypto.randomUUID(), world.x, world.y);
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

    private emitThrottledMove(shape: Shapes) {
        const now = Date.now();
        if (now - this.lastMoveEmit >= MOVE_THROTTLE_MS) {
            this.lastMoveEmit = now;
            this.sendMessage(
                JSON.stringify({
                    type: "shape-moving",
                    payload: { shape },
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
            case "line":
                return { ...base, type: "line", startX: this.startX, startY: this.startY, endX, endY };
            case "triangle":
                return { ...base, type: "triangle", startX: this.startX, startY: this.startY, endX, endY };
            default:
                return null;
        }
    }

    private updateCursor() {
        if (this.tool === "hand" || this.isSpacePressed) {
            this.canvas.style.cursor = "grab";
        } else if (this.isReadOnly || this.tool === "selection") {
            this.canvas.style.cursor = "default";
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
        if (this.tool !== "selection") {
            this.canvas.style.cursor = "crosshair";
            return;
        }

        // Check resize handles first
        if (this.selectedShape) {
            const handle = getResizeHandleAtPosition(
                worldX,
                worldY,
                this.selectedShape,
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

        // Check shape body hover
        const hit = getShapeAtPosition(worldX, worldY, this.shapes, this.viewport.scale);
        this.canvas.style.cursor = hit ? "move" : "default";
    }

    // --- RENDERING ---

    public render() {
        const ctx = this.ctx;
        const { offsetX, offsetY, scale } = this.viewport;

        // 1. Reset transform & paint full-screen background
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
        ctx.fillStyle = "#000000";
        ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

        // 2. Apply infinite canvas camera transform
        ctx.setTransform(scale, 0, 0, scale, offsetX, offsetY);

        // 3. Draw committed shapes
        for (const shape of this.shapes) {
            drawShape(ctx, shape);
        }

        // 4. Draw Excalidraw-style selection box (zoom-invariant lineWidth & handles)
        if (this.selectedShape) {
            const { minX, maxX, minY, maxY } = getShapeBounds(this.selectedShape);
            const padding = SELECTION_PADDING / scale;
            const handleSize = HANDLE_SIZE / scale;

            const left = minX - padding;
            const top = minY - padding;
            const boxW = maxX - minX + padding * 2;
            const boxH = maxY - minY + padding * 2;

            ctx.save();
            ctx.strokeStyle = "#3b82f6";
            ctx.lineWidth = 1.5 / scale;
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
            ctx.restore();
        }

        // 5. Draw live preview (local or collaborator)
        const preview = this.localPreview || this.collaboratorPreview;
        if (preview) {
            ctx.save();
            ctx.strokeStyle = "rgba(59, 130, 246, 0.85)";
            ctx.lineWidth = 1.5 / scale;
            ctx.setLineDash([6 / scale, 6 / scale]);
            drawShapeGeometry(ctx, preview, false);
            ctx.restore();
        }

        ctx.setTransform(1, 0, 0, 1, 0, 0);
    }
}

// --- RENDERING & GEOMETRY HELPERS ---

function drawShape(ctx: CanvasRenderingContext2D, shape: Shapes) {
    ctx.save();
    ctx.globalAlpha = shape.opacity ?? 1;
    ctx.strokeStyle = shape.strokeColor ?? "#ffffff";
    ctx.lineWidth = shape.strokeWidth ?? 1.5;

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
    if (shape.type === "rect") {
        if (hasFill) ctx.fillRect(shape.startX, shape.startY, shape.width, shape.height);
        ctx.strokeRect(shape.startX, shape.startY, shape.width, shape.height);
    } else if (shape.type === "circle") {
        const centreX = (shape.startX + shape.endX) / 2;
        const centreY = (shape.startY + shape.endY) / 2;
        const radiusX = Math.abs(shape.endX - shape.startX) / 2;
        const radiusY = Math.abs(shape.endY - shape.startY) / 2;

        ctx.beginPath();
        ctx.ellipse(centreX, centreY, radiusX, radiusY, 0, 0, Math.PI * 2);
        if (hasFill) ctx.fill();
        ctx.stroke();
    } else if (shape.type === "line") {
        ctx.beginPath();
        ctx.moveTo(shape.startX, shape.startY);
        ctx.lineTo(shape.endX, shape.endY);
        ctx.stroke();
    } else {
        drawTrianglePath(ctx, shape.startX, shape.startY, shape.endX, shape.endY, hasFill);
    }
}

function resizeShape(shape: Shapes, handle: ResizeHandle, mouseX: number, mouseY: number) {
    let { minX, maxX, minY, maxY } = getShapeBounds(shape);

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
    } else {
        shape.startX = minX;
        shape.startY = minY;
        shape.endX = maxX;
        shape.endY = maxY;
    }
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