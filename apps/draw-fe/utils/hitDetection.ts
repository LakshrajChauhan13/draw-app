import { Shapes } from "@/draw";

export type ResizeHandle = "nw" | "ne" | "sw" | "se";

export const HANDLE_SIZE = 8;
export const SELECTION_PADDING = 6;

// Normalizes any shape into { minX, maxX, minY, maxY } even if drawn backwards
export function getShapeBounds(shape: Shapes) {
    if (shape.type === "rect") {
        return {
            minX: Math.min(shape.startX, shape.startX + shape.width),
            maxX: Math.max(shape.startX, shape.startX + shape.width),
            minY: Math.min(shape.startY, shape.startY + shape.height),
            maxY: Math.max(shape.startY, shape.startY + shape.height),
        };
    }

    return {
        minX: Math.min(shape.startX, shape.endX),
        maxX: Math.max(shape.startX, shape.endX),
        minY: Math.min(shape.startY, shape.endY),
        maxY: Math.max(shape.startY, shape.endY),
    };
}

// Shortest distance from point (px, py) to line segment (x1, y1)-(x2, y2)
function distanceToSegment(
    px: number,
    py: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number
): number {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lengthSq = dx * dx + dy * dy;

    if (lengthSq === 0) {
        return Math.hypot(px - x1, py - y1);
    }

    // Project point onto segment and clamp t to [0, 1]
    const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lengthSq));
    const projX = x1 + t * dx;
    const projY = y1 + t * dy;
    return Math.hypot(px - projX, py - projY);
}

// Checks if world point (x, y) hits any of the 4 corner handles (zoom-aware)
export function getResizeHandleAtPosition(
    x: number,
    y: number,
    shape: Shapes,
    scale: number = 1
): ResizeHandle | null {
    const { minX, maxX, minY, maxY } = getShapeBounds(shape);
    const padding = SELECTION_PADDING / scale;
    const hitRadius = HANDLE_SIZE / scale;

    const left = minX - padding;
    const right = maxX + padding;
    const top = minY - padding;
    const bottom = maxY + padding;

    const handles: { name: ResizeHandle; hx: number; hy: number }[] = [
        { name: "nw", hx: left, hy: top },
        { name: "ne", hx: right, hy: top },
        { name: "sw", hx: left, hy: bottom },
        { name: "se", hx: right, hy: bottom },
    ];

    for (const h of handles) {
        if (Math.abs(x - h.hx) <= hitRadius && Math.abs(y - h.hy) <= hitRadius) {
            return h.name;
        }
    }

    return null;
}

export const getShapeAtPosition = (x: number, y: number, shapes: Shapes[], scale: number = 1 ): Shapes | null => {
    const lineThreshold = 8 / scale;

    // Loop backwards so top-most shape is selected first
    for (let i = shapes.length - 1; i >= 0; i--) {
        const shape = shapes[i];

        switch (shape.type) {
            case "rect": {
                const { minX, maxX, minY, maxY } = getShapeBounds(shape);
                if (x >= minX && x <= maxX && y >= minY && y <= maxY) {
                    return shape;
                }
                break;
            }
            case "circle": {
                const centerX = (shape.startX + shape.endX) / 2;
                const centerY = (shape.startY + shape.endY) / 2;
                const radiusX = Math.abs(shape.endX - shape.startX) / 2;
                const radiusY = Math.abs(shape.endY - shape.startY) / 2;

                if (radiusX === 0 || radiusY === 0) break;

                const dx = Math.pow((x - centerX) / radiusX, 2);
                const dy = Math.pow((y - centerY) / radiusY, 2);

                if (dx + dy <= 1) {
                    return shape;
                }
                break;
            }
            case "line": {
                const dist = distanceToSegment(
                    x,
                    y,
                    shape.startX,
                    shape.startY,
                    shape.endX,
                    shape.endY
                );
                if (dist <= lineThreshold) {
                    return shape;
                }
                break;
            }
            case "triangle": {
                const { minX, maxX, minY, maxY } = getShapeBounds(shape);
                if (x >= minX && x <= maxX && y >= minY && y <= maxY) {
                    return shape;
                }
                break;
            }
        }
    }
    return null;
};