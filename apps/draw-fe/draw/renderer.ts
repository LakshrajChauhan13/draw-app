import {
    BoundingBox,
    getCombinedBounds,
    getUnrotatedShapeBounds,
    HANDLE_SIZE,
    ROTATE_HANDLE_OFFSET,
    ROTATE_HANDLE_RADIUS,
    rotatePoint,
    SELECTION_PADDING,
} from "@/utils/hitDetection";
import {
    CanvasTheme,
    DEFAULT_FONT_SIZE,
    ERASER_TRAIL_LIFETIME_MS,
    EraserTrailPoint,
    getFontFamilyCSS,
    normalizeAngle,
    RemotePresence,
    resolveThemeColor,
    Shapes,
    Viewport,
} from "./types";

export interface RenderSceneState {
    viewport: Viewport;
    dpr: number;
    theme: CanvasTheme;
    showGrid: boolean;
    shapes: Shapes[];
    editingTextId: string | null;
    erasingIds: Set<string>;
    localPreview: Shapes | null;
    selectedShapes: Shapes[];
    editingGroupId: string | null;
    isRotating: boolean;
    currentRotationDelta: number;
    marqueeBox: BoundingBox | null;
    eraserTrail: EraserTrailPoint[];
    remotePresences: Map<string, RemotePresence>;
}

export function renderCanvasScene(ctx: CanvasRenderingContext2D, state: RenderSceneState) {
    const { offsetX, offsetY, scale } = state.viewport;
    const { dpr, theme } = state;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    ctx.fillStyle = theme === "dark" ? "#121212" : "#f8fafc";
    ctx.fillRect(0, 0, window.innerWidth, window.innerHeight);

    ctx.setTransform(scale * dpr, 0, 0, scale * dpr, offsetX * dpr, offsetY * dpr);

    // 1. Excalidraw-style infinite grid
    if (state.showGrid) {
        drawGrid(ctx, offsetX, offsetY, scale, theme);
    }

    // 2. Committed shapes
    for (const shape of state.shapes) {
        if (shape.id === state.editingTextId) continue;
        drawShape(ctx, shape, state.erasingIds.has(shape.id), theme);
    }

    // 3. Styled live previews (local + collaborators)
    if (state.localPreview) {
        drawShape(ctx, state.localPreview, false, theme);
    }
    for (const presence of state.remotePresences.values()) {
        if (presence.previewShape) {
            drawShape(ctx, presence.previewShape, false, theme);
        }
    }

    // 4. Remote selections & marquee boxes
    const padding = SELECTION_PADDING / scale;
    drawRemoteSelections(ctx, state.shapes, state.remotePresences, padding, scale);

    // 5. Group-edit parent outline (purple dashed box when double-clicked into a group)
    if (state.editingGroupId) {
        const groupMembers = state.shapes.filter((s) =>
            s.groupIds?.includes(state.editingGroupId!)
        );
        const gBounds = getCombinedBounds(groupMembers);
        if (gBounds) {
            ctx.save();
            ctx.strokeStyle = "rgba(168, 85, 247, 0.75)";
            ctx.lineWidth = 1.5 / scale;
            ctx.setLineDash([6 / scale, 4 / scale]);
            ctx.strokeRect(
                gBounds.minX - padding * 1.6,
                gBounds.minY - padding * 1.6,
                gBounds.maxX - gBounds.minX + padding * 3.2,
                gBounds.maxY - gBounds.minY + padding * 3.2
            );
            ctx.restore();
        }
    }

    // 6. Local selection box, 8 resize handles, rotation handle & locked indicator
    const selected = state.selectedShapes.filter((s) => s.id !== state.editingTextId);
    if (selected.length > 0) {
        drawLocalSelection(ctx, selected, padding, scale, state.isRotating, state.currentRotationDelta);
    }

    // 7. Local marquee drag box
    if (state.marqueeBox) {
        ctx.save();
        const { minX, maxX, minY, maxY } = state.marqueeBox;
        ctx.fillStyle = "rgba(59, 130, 246, 0.12)";
        ctx.strokeStyle = "rgba(59, 130, 246, 0.85)";
        ctx.lineWidth = 1 / scale;
        ctx.fillRect(minX, minY, maxX - minX, maxY - minY);
        ctx.strokeRect(minX, minY, maxX - minX, maxY - minY);
        ctx.restore();
    }

    // 8. Local + remote eraser trails
    const now = performance.now();
    drawEraserTrail(ctx, state.eraserTrail, now, scale, theme);
    for (const presence of state.remotePresences.values()) {
        if (presence.eraserTrail.length > 1) {
            drawEraserTrail(ctx, presence.eraserTrail, now, scale, theme);
        }
    }

    // 9. Collaborator cursors
    drawRemoteCursors(ctx, state.remotePresences, scale, theme);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
}

function drawGrid(
    ctx: CanvasRenderingContext2D,
    offsetX: number,
    offsetY: number,
    scale: number,
    theme: CanvasTheme
) {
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
            theme === "dark" ? "rgba(255, 255, 255, 0.08)" : "rgba(15, 23, 42, 0.09)";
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
        theme === "dark" ? "rgba(255, 255, 255, 0.18)" : "rgba(15, 23, 42, 0.2)";
    ctx.stroke();
    ctx.restore();
}

function drawRemoteSelections(
    ctx: CanvasRenderingContext2D,
    shapes: Shapes[],
    remotePresences: Map<string, RemotePresence>,
    padding: number,
    scale: number
) {
    for (const presence of remotePresences.values()) {
        if (presence.selectedIds.length > 0) {
            const remoteSelected = shapes.filter((s) => presence.selectedIds.includes(s.id));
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
}

function drawLocalSelection(
    ctx: CanvasRenderingContext2D,
    selected: Shapes[],
    padding: number,
    scale: number,
    isRotating: boolean,
    currentRotationDelta: number
) {
    const handleSize = HANDLE_SIZE / scale;
    const rotateOffset = ROTATE_HANDLE_OFFSET / scale;
    const rotateRadius = ROTATE_HANDLE_RADIUS / scale;

    const isSingle = selected.length === 1;
    const anyLocked = selected.some((s) => Boolean(s.locked));
    const allLocked = selected.every((s) => Boolean(s.locked));

    const boxBounds = isSingle
        ? getUnrotatedShapeBounds(selected[0]!)
        : getCombinedBounds(selected);
    if (!boxBounds) return;

    const boxAngle = isSingle ? (selected[0]!.angle ?? 0) : 0;
    const left = boxBounds.minX - padding;
    const top = boxBounds.minY - padding;
    const boxW = boxBounds.maxX - boxBounds.minX + padding * 2;
    const boxH = boxBounds.maxY - boxBounds.minY + padding * 2;
    const midX = left + boxW / 2;
    const midY = top + boxH / 2;
    const rotateY = top - rotateOffset;

    ctx.save();

    // Subtle individual outlines when multiple shapes are selected
    if (!isSingle) {
        ctx.setLineDash([4 / scale, 4 / scale]);
        ctx.strokeStyle = allLocked ? "rgba(245, 158, 11, 0.5)" : "rgba(59, 130, 246, 0.5)";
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

    if (boxAngle !== 0) {
        const cx = (boxBounds.minX + boxBounds.maxX) / 2;
        const cy = (boxBounds.minY + boxBounds.maxY) / 2;
        ctx.translate(cx, cy);
        ctx.rotate(boxAngle);
        ctx.translate(-cx, -cy);
    }

    // Outer frame (amber dashed if locked, blue solid if editable)
    ctx.strokeStyle = anyLocked ? "#f59e0b" : "#3b82f6";
    ctx.lineWidth = 1.5 / scale;
    ctx.setLineDash(anyLocked ? [6 / scale, 4 / scale] : []);
    ctx.strokeRect(left, top, boxW, boxH);

    // Only draw resize & rotation handles when unlocked
    if (!anyLocked) {
        ctx.beginPath();
        ctx.moveTo(midX, top);
        ctx.lineTo(midX, rotateY + rotateRadius);
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(midX, rotateY, rotateRadius, 0, Math.PI * 2);
        ctx.fillStyle = isRotating ? "#3b82f6" : "#ffffff";
        ctx.fill();
        ctx.stroke();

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
    }

    ctx.restore();

    // Locked badge above top-center
    if (anyLocked) {
        const worldBounds = getCombinedBounds(selected);
        if (worldBounds) {
            ctx.save();
            ctx.translate((worldBounds.minX + worldBounds.maxX) / 2, worldBounds.minY - padding);
            ctx.scale(1 / scale, 1 / scale);
            ctx.font = `600 10px ${getFontFamilyCSS("mono")}`;
            const label = "LOCKED";
            const pillW = ctx.measureText(label).width + 14;
            ctx.fillStyle = "rgba(245, 158, 11, 0.2)";
            ctx.strokeStyle = "#f59e0b";
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.roundRect(-pillW / 2, -22, pillW, 17, 5);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = "#fcd34d";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(label, 0, -13.5);
            ctx.restore();
        }
    }

    // Live degree pill while rotating
    if (isRotating) {
        const displayRad = isSingle
            ? (selected[0]!.angle ?? 0)
            : normalizeAngle(currentRotationDelta);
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
        ctx.fillStyle = "#171717";
        ctx.strokeStyle = "#3b82f6";
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.roundRect(-pillW / 2, -32, pillW, 22, 6);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = "#f5f5f5";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(label, 0, -21);
        ctx.restore();
    }
}

function drawEraserTrail(
    ctx: CanvasRenderingContext2D,
    trail: EraserTrailPoint[],
    now: number,
    scale: number,
    theme: CanvasTheme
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
            theme === "dark"
                ? `rgba(210, 210, 220, ${(life * 0.45).toFixed(3)})`
                : `rgba(100, 116, 139, ${(life * 0.45).toFixed(3)})`;
        ctx.lineWidth = (2 + progress * 10) / scale;
        ctx.stroke();
    }
    ctx.restore();
}

function drawRemoteCursors(
    ctx: CanvasRenderingContext2D,
    remotePresences: Map<string, RemotePresence>,
    scale: number,
    theme: CanvasTheme
) {
    for (const cursor of remotePresences.values()) {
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
        ctx.strokeStyle = theme === "dark" ? "#121212" : "#ffffff";
        ctx.lineWidth = 1.6;
        ctx.stroke();

        ctx.font = `600 12px ${getFontFamilyCSS("sans")}`;
        const labelW = ctx.measureText(cursor.username).width + 16;
        ctx.fillStyle = cursor.color;
        ctx.beginPath();
        ctx.roundRect(14, 18, labelW, 24, 12);
        ctx.fill();

        ctx.shadowColor = "transparent";
        ctx.fillStyle = "#ffffff";
        ctx.textBaseline = "middle";
        ctx.fillText(cursor.username, 22, 30);
        ctx.restore();
    }
}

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

    if (shape.strokeStyle === "dashed") ctx.setLineDash([8, 6]);
    else if (shape.strokeStyle === "dotted") ctx.setLineDash([2, 4]);
    else ctx.setLineDash([]);

    const hasFill = Boolean(shape.backgroundColor && shape.backgroundColor !== "transparent");
    if (hasFill) ctx.fillStyle = resolveThemeColor(shape.backgroundColor, theme);

    switch (shape.type) {
        case "rect": {
            const r = shape.roundness ?? 0;
            if (r > 0 && typeof ctx.roundRect === "function") {
                const x = Math.min(shape.startX, shape.startX + shape.width);
                const y = Math.min(shape.startY, shape.startY + shape.height);
                const w = Math.abs(shape.width);
                const h = Math.abs(shape.height);
                ctx.beginPath();
                ctx.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2));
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
            const cx = (shape.startX + shape.endX) / 2;
            const cy = (shape.startY + shape.endY) / 2;
            const rx = Math.abs(shape.endX - shape.startX) / 2;
            const ry = Math.abs(shape.endY - shape.startY) / 2;
            ctx.beginPath();
            ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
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
            const a = Math.atan2(shape.endY - shape.startY, shape.endX - shape.startX);
            ctx.beginPath();
            ctx.moveTo(shape.startX, shape.startY);
            ctx.lineTo(shape.endX, shape.endY);
            ctx.moveTo(shape.endX, shape.endY);
            ctx.lineTo(
                shape.endX - headLength * Math.cos(a - Math.PI / 6),
                shape.endY - headLength * Math.sin(a - Math.PI / 6)
            );
            ctx.moveTo(shape.endX, shape.endY);
            ctx.lineTo(
                shape.endX - headLength * Math.cos(a + Math.PI / 6),
                shape.endY - headLength * Math.sin(a + Math.PI / 6)
            );
            ctx.stroke();
            break;
        }
        case "triangle": {
            ctx.beginPath();
            ctx.moveTo((shape.startX + shape.endX) / 2, shape.startY);
            ctx.lineTo(shape.endX, shape.endY);
            ctx.lineTo(shape.startX, shape.endY);
            ctx.closePath();
            if (hasFill) {
                ctx.globalAlpha = fillAlpha;
                ctx.fill();
                ctx.globalAlpha = baseAlpha;
            }
            ctx.stroke();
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
            ctx.fillStyle = strokeColor;

            const drawX =
                align === "center"
                    ? shape.startX + shape.width / 2
                    : align === "right"
                      ? shape.startX + shape.width
                      : shape.startX;

            shape.text.split("\n").forEach((line, idx) => {
                ctx.fillText(line, drawX, shape.startY + idx * lineHeight);
            });
            break;
        }
    }

    ctx.restore();
}