import { Shapes } from "@/draw";

export type ResizeHandle = "nw" | "ne" | "sw" | "se";

export const HANDLE_SIZE = 8;
export const SELECTION_PADDING = 6;

// Normalizes any shape into { minX, maxX, minY, maxY } even if drawn backwards (negative width/height)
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

// Checks if the mouse click landed on one of the 4 corner resize handles of the selected shape
export function getResizeHandleAtPosition(
    x: number,
    y: number,
    shape: Shapes
): ResizeHandle | null {
    const { minX, maxX, minY, maxY } = getShapeBounds(shape);
    const left = minX - SELECTION_PADDING;
    const right = maxX + SELECTION_PADDING;
    const top = minY - SELECTION_PADDING;
    const bottom = maxY + SELECTION_PADDING;

    const hitRadius = HANDLE_SIZE;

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

export const getShapeAtPosition = (x: number, y: number, shapes: Shapes[]): Shapes | null => {
    // Loop backwards to select the shape drawn last (visually on top)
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
            case "line":
            case "triangle": {
                const { minX, maxX, minY, maxY } = getShapeBounds(shape);
                if (x >= minX && x <= maxX && y >= minY && y <= maxY) {
                    return shape;
                }
                break;
            }
        }
    }
    return null; // Clicked on empty canvas
};