import { CanvasTheme, drawShape, Shapes } from "@/draw";
import { getCombinedBounds } from "@/utils/hitDetection";

const EXPORT_PADDING = 32;
const DEFAULT_FONT_SIZE = 20;
const FONT_FAMILY = "ui-sans-serif, system-ui, -apple-system, sans-serif";

function triggerDownload(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

function escapeXml(str: string): string {
    return str
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
}

function resolveColor(color: string | undefined, theme: CanvasTheme, fallback: string): string {
    const c = (color ?? fallback).toLowerCase();
    if (theme === "light" && (c === "#ffffff" || c === "#fff")) return "#111827";
    if (theme === "dark" && (c === "#000000" || c === "#000" || c === "#111827")) return "#ffffff";
    return color ?? fallback;
}

export function exportToPNG(shapes: Shapes[], theme: CanvasTheme, filename = "canvas.png") {
    const bounds = getCombinedBounds(shapes);
    if (!bounds) return false;

    const width = Math.ceil(bounds.maxX - bounds.minX + EXPORT_PADDING * 2);
    const height = Math.ceil(bounds.maxY - bounds.minY + EXPORT_PADDING * 2);
    const scale = 2; // 2x crisp Retina export

    const offscreen = document.createElement("canvas");
    offscreen.width = width * scale;
    offscreen.height = height * scale;

    const ctx = offscreen.getContext("2d");
    if (!ctx) return false;

    ctx.scale(scale, scale);
    ctx.fillStyle = theme === "dark" ? "#000000" : "#f8fafc";
    ctx.fillRect(0, 0, width, height);

    ctx.translate(-bounds.minX + EXPORT_PADDING, -bounds.minY + EXPORT_PADDING);
    for (const shape of shapes) {
        drawShape(ctx, shape, false, theme);
    }

    offscreen.toBlob((blob) => {
        if (blob) triggerDownload(blob, filename);
    }, "image/png");
    return true;
}

export function exportToSVG(shapes: Shapes[], theme: CanvasTheme, filename = "canvas.svg") {
    const bounds = getCombinedBounds(shapes);
    if (!bounds) return false;

    const x = bounds.minX - EXPORT_PADDING;
    const y = bounds.minY - EXPORT_PADDING;
    const w = Math.ceil(bounds.maxX - bounds.minX + EXPORT_PADDING * 2);
    const h = Math.ceil(bounds.maxY - bounds.minY + EXPORT_PADDING * 2);
    const bg = theme === "dark" ? "#000000" : "#f8fafc";

    const elements: string[] = [
        `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${bg}" />`,
    ];

    for (const s of shapes) {
        const stroke = resolveColor(s.strokeColor, theme, "#ffffff");
        const sw = s.strokeWidth ?? 1.5;
        const opacity = s.opacity ?? 1;
        const dash =
            s.strokeStyle === "dashed"
                ? ' stroke-dasharray="8 6"'
                : s.strokeStyle === "dotted"
                  ? ' stroke-dasharray="2 4"'
                  : "";

        const hasFill = Boolean(s.backgroundColor && s.backgroundColor !== "transparent");
        const fill = hasFill ? resolveColor(s.backgroundColor, theme, "none") : "none";
        const fillOpacity = hasFill && s.fillStyle === "translucent" ? 0.3 : 1;
        const common = `stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" opacity="${opacity}"${dash}`;

        switch (s.type) {
            case "rect": {
                const rx = Math.min(s.startX, s.startX + s.width);
                const ry = Math.min(s.startY, s.startY + s.height);
                const rw = Math.abs(s.width);
                const rh = Math.abs(s.height);
                const r = Math.min(s.roundness ?? 0, rw / 2, rh / 2);
                elements.push(
                    `<rect x="${rx}" y="${ry}" width="${rw}" height="${rh}" rx="${r}" ry="${r}" fill="${fill}" fill-opacity="${fillOpacity}" ${common} />`
                );
                break;
            }
            case "circle": {
                const cx = (s.startX + s.endX) / 2;
                const cy = (s.startY + s.endY) / 2;
                const rx = Math.abs(s.endX - s.startX) / 2;
                const ry = Math.abs(s.endY - s.startY) / 2;
                elements.push(
                    `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${fill}" fill-opacity="${fillOpacity}" ${common} />`
                );
                break;
            }
            case "diamond": {
                const mx = (s.startX + s.endX) / 2;
                const my = (s.startY + s.endY) / 2;
                const pts = `${mx},${s.startY} ${s.endX},${my} ${mx},${s.endY} ${s.startX},${my}`;
                elements.push(
                    `<polygon points="${pts}" fill="${fill}" fill-opacity="${fillOpacity}" ${common} />`
                );
                break;
            }
            case "triangle": {
                const topX = (s.startX + s.endX) / 2;
                const pts = `${topX},${s.startY} ${s.endX},${s.endY} ${s.startX},${s.endY}`;
                elements.push(
                    `<polygon points="${pts}" fill="${fill}" fill-opacity="${fillOpacity}" ${common} />`
                );
                break;
            }
            case "line": {
                elements.push(
                    `<line x1="${s.startX}" y1="${s.startY}" x2="${s.endX}" y2="${s.endY}" ${common} />`
                );
                break;
            }
            case "arrow": {
                const headLen = 14 + sw * 2;
                const angle = Math.atan2(s.endY - s.startY, s.endX - s.startX);
                const x1 = s.endX - headLen * Math.cos(angle - Math.PI / 6);
                const y1 = s.endY - headLen * Math.sin(angle - Math.PI / 6);
                const x2 = s.endX - headLen * Math.cos(angle + Math.PI / 6);
                const y2 = s.endY - headLen * Math.sin(angle + Math.PI / 6);
                const d = `M ${s.startX} ${s.startY} L ${s.endX} ${s.endY} M ${s.endX} ${s.endY} L ${x1} ${y1} M ${s.endX} ${s.endY} L ${x2} ${y2}`;
                elements.push(`<path d="${d}" fill="none" ${common} />`);
                break;
            }
            case "freedraw": {
                if (s.points.length === 0) break;
                let d = `M ${s.points[0].x} ${s.points[0].y}`;
                for (let i = 1; i < s.points.length - 1; i++) {
                    const midX = (s.points[i].x + s.points[i + 1].x) / 2;
                    const midY = (s.points[i].y + s.points[i + 1].y) / 2;
                    d += ` Q ${s.points[i].x} ${s.points[i].y} ${midX} ${midY}`;
                }
                if (s.points.length > 1) {
                    const last = s.points[s.points.length - 1];
                    d += ` L ${last.x} ${last.y}`;
                }
                elements.push(`<path d="${d}" fill="none" ${common} />`);
                break;
            }
            case "text": {
                const fs = s.fontSize ?? DEFAULT_FONT_SIZE;
                const lh = fs * 1.25;
                const lines = s.text.split("\n");
                const tspans = lines
                    .map(
                        (line, idx) =>
                            `<tspan x="${s.startX}" y="${s.startY + fs + idx * lh}">${escapeXml(line)}</tspan>`
                    )
                    .join("");
                elements.push(
                    `<text fill="${stroke}" font-size="${fs}" font-family="${FONT_FAMILY}" opacity="${opacity}">${tspans}</text>`
                );
                break;
            }
        }
    }

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x} ${y} ${w} ${h}" width="${w}" height="${h}">\n${elements.join("\n")}\n</svg>`;
    triggerDownload(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }), filename);
    return true;
}

export function exportToJSON(shapes: Shapes[], filename = "canvas.drawapp.json") {
    const payload = {
        type: "draw-app",
        version: 1,
        exportedAt: new Date().toISOString(),
        shapes,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    triggerDownload(blob, filename);
}

export function parseImportedJSON(rawText: string): Shapes[] {
    const parsed = JSON.parse(rawText);
    const list: unknown = Array.isArray(parsed) ? parsed : parsed?.shapes;
    if (!Array.isArray(list)) {
        throw new Error("Invalid file format: expected a shapes array.");
    }

    const validTypes = new Set([
        "rect",
        "circle",
        "diamond",
        "line",
        "arrow",
        "triangle",
        "freedraw",
        "text",
    ]);

    return list
        .filter((item): item is Shapes => Boolean(item && typeof item === "object" && validTypes.has((item as Shapes).type)))
        .map((shape) => ({
            ...structuredClone(shape),
            // Fresh UUID avoids colliding with existing shapeId unique constraint in Postgres
            id: crypto.randomUUID(),
        }));
}