import { ShapeType } from "@/app/component/Canvas";
import {
    getResizeHandleAtPosition,
    getShapeAtPosition,
    getShapeBounds,
    HANDLE_SIZE,
    ResizeHandle,
    SELECTION_PADDING,
} from "@/utils/hitDetection";
import { RefObject } from "react";
import { SendMessage } from "react-use-websocket";

export type Shapes = {
    id: string;
    type: "rect";
    startX: number;
    startY: number;
    width: number;
    height: number;
} | {
    id: string;
    type: "circle";
    startX: number;
    startY: number;
    endX: number;
    endY: number;
} | {
    id: string;
    type: "line";
    startX: number;
    startY: number;
    endX: number;
    endY: number;
} | {
    id: string;
    type: "triangle";
    startX: number;
    startY: number;
    endX: number;
    endY: number;
};

export function draw(
    canvas: HTMLCanvasElement,
    sendMessage: SendMessage,
    gotExistingShapes: Shapes[],
    currentToolRef: RefObject<ShapeType>,
    isReadOnly: boolean
) {
    const existingShapes: Shapes[] = gotExistingShapes;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
        return;
    }

    const getLocalCoordinates = (e: MouseEvent) => {
        const rect = canvas.getBoundingClientRect();
        const scaleX = canvas.width / rect.width;
        const scaleY = canvas.height / rect.height;
        return {
            x: (e.clientX - rect.left) * scaleX,
            y: (e.clientY - rect.top) * scaleY,
        };
    };

    renderCanvas(ctx, canvas, existingShapes, null, null);

    if (isReadOnly) {
        return () => {};
    }

    let clicked = false;
    let startX = 0;
    let startY = 0;

    // Selection, drag, and resize state
    let selectedShape: Shapes | null = null;
    let dragOffsetX = 0;
    let dragOffsetY = 0;
    let action: "none" | "moving" | "resizing" | "drawing" = "none";
    let activeHandle: ResizeHandle | null = null;

    const onMouseDown = (e: MouseEvent) => {
        clicked = true;
        const coords = getLocalCoordinates(e);
        startX = coords.x;
        startY = coords.y;

        if (currentToolRef.current === "selection") {
            // 1. Check if user clicked a corner resize handle on the currently selected shape
            if (selectedShape) {
                const handle = getResizeHandleAtPosition(coords.x, coords.y, selectedShape);
                if (handle) {
                    action = "resizing";
                    activeHandle = handle;
                    return;
                }
            }

            // 2. Otherwise check if user clicked inside any shape
            const hit = getShapeAtPosition(coords.x, coords.y, existingShapes);
            if (hit) {
                selectedShape = hit;
                action = "moving";
                dragOffsetX = coords.x - hit.startX;
                dragOffsetY = coords.y - hit.startY;
            } else {
                selectedShape = null;
                action = "none";
            }

            // Immediately redraw so the selection box appears or disappears on click
            renderCanvas(ctx, canvas, existingShapes, null, selectedShape?.id ?? null);
            return;
        }

        // Switching to any drawing tool clears the active selection
        selectedShape = null;
        action = "drawing";
    };

    const onMouseMove = (e: MouseEvent) => {
        if (!clicked) return;

        const coords = getLocalCoordinates(e);
        const currentTool = currentToolRef.current;

        // --- MOVING EXISTING SHAPE ---
        if (action === "moving" && selectedShape) {
            const newStartX = coords.x - dragOffsetX;
            const newStartY = coords.y - dragOffsetY;
            const dx = newStartX - selectedShape.startX;
            const dy = newStartY - selectedShape.startY;

            selectedShape.startX = newStartX;
            selectedShape.startY = newStartY;

            if (
                selectedShape.type === "circle" ||
                selectedShape.type === "line" ||
                selectedShape.type === "triangle"
            ) {
                selectedShape.endX += dx;
                selectedShape.endY += dy;
            }

            renderCanvas(ctx, canvas, existingShapes, null, selectedShape.id);
            // Send "shape-moving" instead of "draw-preview" so collaborators see the actual shape move
            sendMessage(JSON.stringify({
                type: "shape-moving",
                payload: { shape: selectedShape },
            }));
            return;
        }

        // --- RESIZING EXISTING SHAPE ---
        if (action === "resizing" && selectedShape && activeHandle) {
            resizeShape(selectedShape, activeHandle, coords.x, coords.y);
            renderCanvas(ctx, canvas, existingShapes, null, selectedShape.id);
            sendMessage(JSON.stringify({
                type: "shape-moving",
                payload: { shape: selectedShape },
            }));
            return;
        }

        // --- DRAWING NEW SHAPE PREVIEW ---
        if (action === "drawing" && currentTool !== "selection") {
            const width = coords.x - startX;
            const height = coords.y - startY;
            const tempId = "preview";
            let localPreview: Shapes;

            switch (currentTool) {
                case "rect":
                    localPreview = { id: tempId, type: "rect", startX, startY, height, width };
                    break;
                case "circle":
                    localPreview = { id: tempId, type: "circle", startX, startY, endX: coords.x, endY: coords.y };
                    break;
                case "line":
                    localPreview = { id: tempId, type: "line", startX, startY, endX: coords.x, endY: coords.y };
                    break;
                case "triangle":
                    localPreview = { id: tempId, type: "triangle", startX, startY, endX: coords.x, endY: coords.y };
                    break;
                default:
                    return;
            }

            renderCanvas(ctx, canvas, existingShapes, localPreview, null);
            sendMessage(JSON.stringify({
                type: "draw-preview",
                payload: { previewShape: localPreview },
            }));
        }
    };

    const onMouseUp = (e: MouseEvent) => {
        if (!clicked) return;
        clicked = false;

        // --- FINISH MOVING OR RESIZING ---
        if (action === "moving" || action === "resizing") {
            if (selectedShape) {
                sendMessage(JSON.stringify({
                    type: "update-shape",
                    payload: { shape: selectedShape },
                }));
            }
            // Keep selectedShape active so the blue bounding box stays visible after drop
            action = "none";
            activeHandle = null;
            return;
        }

        if (action !== "drawing") return;
        action = "none";

        // --- FINISH DRAWING NEW SHAPE ---
        const coords = getLocalCoordinates(e);
        const currentTool = currentToolRef.current;
        const width = coords.x - startX;
        const height = coords.y - startY;
        const id = crypto.randomUUID();
        let shape: Shapes;

        switch (currentTool) {
            case "rect":
                shape = { id, type: "rect", startX, startY, height, width };
                break;
            case "circle":
                shape = { id, type: "circle", startX, startY, endX: coords.x, endY: coords.y };
                break;
            case "line":
                shape = { id, type: "line", startX, startY, endX: coords.x, endY: coords.y };
                break;
            case "triangle":
                shape = { id, type: "triangle", startX, startY, endX: coords.x, endY: coords.y };
                break;
            default:
                return;
        }

        existingShapes.push(shape);
        sendMessage(JSON.stringify({ type: "clear-preview" }));
        renderCanvas(ctx, canvas, existingShapes, null, null);
        sendMessage(JSON.stringify({
            type: "draw",
            payload: { shape },
        }));
    };

    canvas.addEventListener("mousedown", onMouseDown);
    canvas.addEventListener("mouseup", onMouseUp);
    canvas.addEventListener("mousemove", onMouseMove);

    return () => {
        canvas.removeEventListener("mousedown", onMouseDown);
        canvas.removeEventListener("mouseup", onMouseUp);
        canvas.removeEventListener("mousemove", onMouseMove);
    };
}

export function renderCanvas(
    ctx: CanvasRenderingContext2D,
    canvas: HTMLCanvasElement,
    existingShapes: Shapes[],
    activePreview: Shapes | null,
    selectedShapeId: string | null = null
) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "rgba(0, 0, 0)";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    existingShapes.forEach((shape) => {
        ctx.strokeStyle = "rgba(255, 255, 255)";
        ctx.lineWidth = 1;

        if (shape.type === "rect") {
            ctx.strokeRect(shape.startX, shape.startY, shape.width, shape.height);
        } else if (shape.type === "circle") {
            const width = shape.endX - shape.startX;
            const height = shape.endY - shape.startY;
            const centreX = (shape.startX + shape.endX) / 2;
            const centreY = (shape.startY + shape.endY) / 2;
            const radiusX = Math.abs(width) / 2;
            const radiusY = Math.abs(height) / 2;

            ctx.beginPath();
            ctx.ellipse(centreX, centreY, radiusX, radiusY, 0, 0, Math.PI * 2);
            ctx.stroke();
        } else if (shape.type === "line") {
            ctx.beginPath();
            ctx.moveTo(shape.startX, shape.startY);
            ctx.lineTo(shape.endX, shape.endY);
            ctx.stroke();
        } else {
            drawTrianglePath(ctx, shape.startX, shape.startY, shape.endX, shape.endY);
        }
    });

    // Draw Excalidraw-style selection box and 4 corner resize handles
    if (selectedShapeId) {
        const selected = existingShapes.find((s) => s.id === selectedShapeId);
        if (selected) {
            const { minX, maxX, minY, maxY } = getShapeBounds(selected);
            const left = minX - SELECTION_PADDING;
            const top = minY - SELECTION_PADDING;
            const boxW = maxX - minX + SELECTION_PADDING * 2;
            const boxH = maxY - minY + SELECTION_PADDING * 2;

            ctx.strokeStyle = "#3b82f6";
            ctx.lineWidth = 1.5;
            ctx.strokeRect(left, top, boxW, boxH);

            const corners = [
                [left, top],
                [left + boxW, top],
                [left, top + boxH],
                [left + boxW, top + boxH],
            ];

            ctx.fillStyle = "#ffffff";
            for (const [cx, cy] of corners) {
                ctx.fillRect(cx - HANDLE_SIZE / 2, cy - HANDLE_SIZE / 2, HANDLE_SIZE, HANDLE_SIZE);
                ctx.strokeRect(cx - HANDLE_SIZE / 2, cy - HANDLE_SIZE / 2, HANDLE_SIZE, HANDLE_SIZE);
            }

            ctx.lineWidth = 1;
        }
    }

    ctx.strokeStyle = "rgba(59, 130, 246, 0.8)";
    ctx.setLineDash([6, 6]);

    if (activePreview) {
        if (activePreview.type === "rect") {
            ctx.strokeRect(activePreview.startX, activePreview.startY, activePreview.width, activePreview.height);
        } else if (activePreview.type === "circle") {
            const width = activePreview.endX - activePreview.startX;
            const height = activePreview.endY - activePreview.startY;
            const centreX = (activePreview.startX + activePreview.endX) / 2;
            const centreY = (activePreview.startY + activePreview.endY) / 2;
            const radiusX = Math.abs(width) / 2;
            const radiusY = Math.abs(height) / 2;

            ctx.beginPath();
            ctx.ellipse(centreX, centreY, radiusX, radiusY, 0, 0, Math.PI * 2);
            ctx.stroke();
        } else if (activePreview.type === "line") {
            ctx.beginPath();
            ctx.moveTo(activePreview.startX, activePreview.startY);
            ctx.lineTo(activePreview.endX, activePreview.endY);
            ctx.stroke();
        } else {
            drawTrianglePath(ctx, activePreview.startX, activePreview.startY, activePreview.endX, activePreview.endY);
        }
    }
    ctx.setLineDash([]);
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
    endY: number
) {
    const topX = (startX + endX) / 2;
    const topY = startY;

    ctx.beginPath();
    ctx.moveTo(topX, topY);
    ctx.lineTo(endX, endY);
    ctx.lineTo(startX, endY);
    ctx.closePath();
    ctx.stroke();
}