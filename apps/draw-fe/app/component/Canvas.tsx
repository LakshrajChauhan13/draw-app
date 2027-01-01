"use client";

import { WSMessageListener } from "@/ContextAPI/WebSocketContextProvider";
import {
    CanvasEngine,
    CanvasTheme,
    ContextMenuRequest,
    DEFAULT_SHAPE_STYLE,
    Shapes,
    ShapeStyle,
    TextEditRequest,
    getColorForUser,
    RoomParticipant,
    getFontFamilyCSS,
} from "@/draw";
import { useEffect, useRef, useState } from "react";
import { ReadyState, SendMessage } from "react-use-websocket";
import { CircleIcon, LineIcon, RectIcon, TriangleIcon } from "@/icons/icons";
import ToolButton from "./ShapesButton";
import { toast } from "sonner";
import { AccessMode } from "./RoomCanvas";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuGroup,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useToggleModeAccess } from "../hooks/useToggleAccessModeMutation";
import { PrivateCanvasPage } from "./PrivateCanvasPage";
import {
    ChevronDown,
    Diamond,
    Download,
    Eraser,
    FileJson,
    Grid3X3,
    Hand,
    Image as ImageIcon,
    Menu,
    Minus,
    Moon,
    MousePointer2,
    MoveRight,
    Pencil,
    Plus,
    Redo2,
    Sun,
    Type,
    Undo2,
    Upload,
    Eye,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { AlertDialogNew } from "./AlertDialogNew";
import { PropertiesPanel } from "./PropertiesPanel";
import { CanvasContextMenu } from "./CanvasContextMenu";
import {
    exportToJSON,
    exportToPNG,
    exportToSVG,
    parseImportedJSON,
} from "@/utils/exportCanvas";

export type ShapeType =
    | "hand"
    | "selection"
    | "rect"
    | "diamond"
    | "circle"
    | "triangle"
    | "arrow"
    | "line"
    | "freedraw"
    | "text"
    | "eraser";

type toolType = {
    name: ShapeType;
    icon: React.ReactNode;
};

const MIN_FONT_SIZE = 10;
const MAX_FONT_SIZE = 200;
const FONT_STEP = 2;

export function Canvas({
    roomId,
    sendMessage,
    subscribe,
    gotExistingShapes,
    accessMode,
    admin,
    initialRevision,
    readyState,
}: {
    roomId: string;
    sendMessage: SendMessage;
    subscribe: (listener: WSMessageListener) => () => void;
    gotExistingShapes: Shapes[];
    accessMode: AccessMode;
    admin: boolean;
    initialRevision: number;
    readyState: ReadyState;
}) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const engineRef = useRef<CanvasEngine | null>(null);
    const textInputRef = useRef<HTMLTextAreaElement | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);

    const [currentTool, setCurrentTool] = useState<ShapeType>("selection");
    const [zoom, setZoom] = useState<number>(1);
    const [localAccessMode, setLocalAccessMode] = useState<AccessMode>(accessMode);
    const [theme, setTheme] = useState<CanvasTheme>("dark");
    const [showGrid, setShowGrid] = useState<boolean>(false);
    const [selfUserId, setSelfUserId] = useState<string | null>(null);
    const [participants, setParticipants] = useState<RoomParticipant[]>([]);
    const [followingUserId, setFollowingUserId] = useState<string | null>(null);
    const [contextMenu, setContextMenu] = useState<ContextMenuRequest | null>(null);

    // Properties panel + undo/redo state
    const [activeStyle, setActiveStyle] = useState<ShapeStyle>(DEFAULT_SHAPE_STYLE);
    const [selectedShapes, setSelectedShapes] = useState<Shapes[]>([]);
    const [canUndo, setCanUndo] = useState<boolean>(false);
    const [canRedo, setCanRedo] = useState<boolean>(false);

    // Inline text editor overlay state
    const [textEdit, setTextEdit] = useState<TextEditRequest | null>(null);
    const [textValue, setTextValue] = useState<string>("");

    const { toggleAccessModeMutation } = useToggleModeAccess();
    const router = useRouter();

    const isReadOnly = !admin && localAccessMode === "PUBLIC_VIEW";

    const tools: toolType[] = [
        { name: "hand", icon: <Hand className="w-4 h-4" /> },
        { name: "selection", icon: <MousePointer2 className="w-4 h-4" /> },
        { name: "rect", icon: <RectIcon /> },
        { name: "diamond", icon: <Diamond className="w-4 h-4" /> },
        { name: "circle", icon: <CircleIcon /> },
        { name: "triangle", icon: <TriangleIcon /> },
        { name: "arrow", icon: <MoveRight className="w-4 h-4" /> },
        { name: "line", icon: <LineIcon /> },
        { name: "freedraw", icon: <Pencil className="w-4 h-4" /> },
        { name: "text", icon: <Type className="w-4 h-4" /> },
        { name: "eraser", icon: <Eraser className="w-4 h-4" /> },
    ];

    // 1. Mount CanvasEngine once
    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;

        const engine = new CanvasEngine(
            canvas,
            sendMessage,
            gotExistingShapes,
            currentTool,
            isReadOnly,
            {
                initialRevision,
                onZoomChange: (newScale) => setZoom(newScale),
                onRequestTextEdit: (req) => {
                    setTextEdit(req);
                    setTextValue(req.initialText);
                },
                onFollowChange: (uid) => setFollowingUserId(uid),
                onContextMenu: (req) => setContextMenu(req),
                onToolChange: (tool) => setCurrentTool(tool),
                onSelectionChange: (selected) => setSelectedShapes(selected),
                onHistoryChange: (u, r) => {
                    setCanUndo(u);
                    setCanRedo(r);
                },
            }
        );
        engineRef.current = engine;

        return () => {
            engine.destroy();
            engineRef.current = null;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [roomId, sendMessage]);

    // 1B. Join room on initial connect AND automatically catch up after any reconnect
    useEffect(() => {
        if (readyState !== ReadyState.OPEN) return;

        const lastKnownRevision =
            engineRef.current?.getRoomRevision() ?? initialRevision;

        sendMessage(
            JSON.stringify({
                type: "join",
                payload: { roomId, lastKnownRevision },
            })
        );
    }, [readyState, roomId, sendMessage, initialRevision]);

    // 2. Focus inline textarea when text editing opens
    useEffect(() => {
        if (textEdit && textInputRef.current) {
            textInputRef.current.focus();
            const len = textInputRef.current.value.length;
            textInputRef.current.setSelectionRange(len, len);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [textEdit?.shapeId, textEdit?.worldX, textEdit?.worldY]);

    // 3. Sync read-only changes without resetting pan/zoom
    useEffect(() => {
        engineRef.current?.setReadOnly(isReadOnly);
    }, [isReadOnly]);

    // 4. Excalidraw-style keyboard shortcuts for tools
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (
                e.target instanceof HTMLInputElement ||
                e.target instanceof HTMLTextAreaElement ||
                e.ctrlKey ||
                e.metaKey ||
                e.altKey
            ) {
                return;
            }

            const keyMap: Record<string, ShapeType> = {
                h: "hand",
                v: "selection",
                "1": "selection",
                r: "rect",
                "2": "rect",
                d: "diamond",
                "3": "diamond",
                o: "circle",
                "4": "circle",
                a: "arrow",
                "5": "arrow",
                l: "line",
                "6": "line",
                p: "freedraw",
                "7": "freedraw",
                t: "text",
                "8": "text",
                e: "eraser",
                "0": "eraser",
            };

            const nextTool = keyMap[e.key.toLowerCase()];
            if (!nextTool) return;
            if (isReadOnly && nextTool !== "hand") return;

            setCurrentTool(nextTool);
            engineRef.current?.setTool(nextTool);
        };

        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [isReadOnly]);

    // 5. Handle EVERY incoming WebSocket message directly via pub/sub (zero dropped frames)
    useEffect(() => {
        return subscribe((event) => {
            if (typeof event.data !== "string") return;

            try {
                const data = JSON.parse(event.data);

                if (data.type === "joined" && data.payload?.selfUserId) {
                    setSelfUserId(data.payload.selfUserId);
                }

                if (data.type === "room-users" && Array.isArray(data.payload?.users)) {
                    setParticipants(
                        data.payload.users.map((u: { userId: string; username: string }) => ({
                            ...u,
                            color: getColorForUser(u.userId),
                        }))
                    );
                }

                if (data.type === "access-mode-update" && data.payload?.accessMode) {
                    setLocalAccessMode(data.payload.accessMode);
                }

                if (data.type === "system" && data.message) {
                    toast.message(data.message);
                }

                if (data.type === "error" && data.message) {
                    toast.error(data.message);
                }

                const engine = engineRef.current;
                if (!engine) return;

                if (data.type === "ack" && data.payload) {
                    engine.handleAck(data.payload);
                }

                if (data.type === "sync-state" && data.payload) {
                    engine.applySyncState(data.payload.shapes, data.payload.roomRevision);
                }

                if (data.type === "received" && data.payload?.drawing) {
                    engine.addRemoteShape(data.payload.drawing, data.payload.roomRevision);
                }

                if (data.type === "shape-updated" && data.payload?.shape) {
                    engine.updateRemoteShape(data.payload.shape, data.payload.roomRevision);
                }

                if (data.type === "shapes-updated" && Array.isArray(data.payload?.shapes)) {
                    engine.updateRemoteShapes(data.payload.shapes, data.payload.roomRevision);
                }

                if (data.type === "shape-reordered" && data.payload) {
                    engine.reorderRemoteShape(
                        data.payload.shapeId,
                        data.payload.orderKey,
                        data.payload.version,
                        data.payload.roomRevision
                    );
                }

                if (data.type === "shape-deleted" && data.payload?.shapeId) {
                    engine.deleteRemoteShape(data.payload.shapeId, data.payload.roomRevision);
                }

                if (data.type === "canvas-cleared") {
                    engine.clearRemoteCanvas(data.payload?.roomRevision);
                }

                if (data.type === "cursor-update" && data.payload) {
                    engine.updateRemoteCursor(
                        data.payload.userId,
                        data.payload.username,
                        data.payload.x,
                        data.payload.y,
                        data.payload.viewport
                    );
                }

                if (data.type === "presence-update" && data.payload) {
                    engine.updateRemotePresence(data.payload);
                }

                if (data.type === "cursor-leave" && data.payload?.userId) {
                    engine.removeRemoteCursor(data.payload.userId);
                }

                if (data.type === "live-preview-update" && data.payload?.previewShape) {
                    engine.setCollaboratorPreview(
                        data.payload.previewShape,
                        data.payload.userId
                    );
                }

                if (data.type === "clear-live-preview") {
                    engine.setCollaboratorPreview(null, data.payload?.userId);
                }
            } catch (error) {
                console.error("Payload synchronization error exception:", error);
            }
        });
    }, [subscribe]);

    const handleToolChange = (tool: ShapeType) => {
        setContextMenu(null);
        setCurrentTool(tool);
        engineRef.current?.setTool(tool);
    };

    const handleTextChange = (nextVal: string) => {
        setTextValue(nextVal);
        if (textEdit) {
            engineRef.current?.emitLiveTextPreview(
                textEdit.shapeId,
                nextVal,
                textEdit.worldX,
                textEdit.worldY,
                textEdit.fontSize,
                textEdit.fontFamily,
                textEdit.textAlign
            );
        }
    };

    const handleStyleChange = (patch: Partial<ShapeStyle>) => {
        setActiveStyle((prev) => ({ ...prev, ...patch }));
        engineRef.current?.updateStyle(patch);
    };

    const handleToggleTheme = () => {
        const next: CanvasTheme = theme === "dark" ? "light" : "dark";
        setTheme(next);
        engineRef.current?.setTheme(next);
    };

    const handleToggleGrid = () => {
        const next = !showGrid;
        setShowGrid(next);
        engineRef.current?.setShowGrid(next);
    };

    const handleExportPNG = () => {
        const shapes = engineRef.current?.getShapes() ?? [];
        if (!exportToPNG(shapes, theme, `canvas-${roomId.slice(0, 6)}.png`)) {
            toast.error("Canvas is empty — nothing to export.");
        }
    };

    const handleExportSVG = () => {
        const shapes = engineRef.current?.getShapes() ?? [];
        if (!exportToSVG(shapes, theme, `canvas-${roomId.slice(0, 6)}.svg`)) {
            toast.error("Canvas is empty — nothing to export.");
        }
    };

    const handleExportJSON = () => {
        const shapes = engineRef.current?.getShapes() ?? [];
        exportToJSON(shapes, `canvas-${roomId.slice(0, 6)}.drawapp.json`);
        toast.success("Scene exported as JSON.");
    };

    const handleImportJSON = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
            const text = await file.text();
            const shapes = parseImportedJSON(text);
            if (shapes.length === 0) {
                toast.error("No valid shapes found in file.");
            } else {
                engineRef.current?.importShapes(shapes);
                toast.success(`Imported ${shapes.length} shape(s).`);
            }
        } catch {
            toast.error("Invalid JSON file.");
        } finally {
            e.target.value = "";
        }
    };

    const handleCommitText = (returnToSelection: boolean = false) => {
        if (!textEdit) return;
        engineRef.current?.commitTextEdit(
            textEdit.shapeId,
            textValue,
            textEdit.worldX,
            textEdit.worldY,
            textEdit.fontSize,
            textEdit.fontFamily,
            textEdit.textAlign
        );
        setTextEdit(null);
        setTextValue("");

        if (returnToSelection) {
            setCurrentTool("selection");
            engineRef.current?.setTool("selection");
        }
    };

    const handleTextKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if ((e.ctrlKey || e.metaKey) && e.shiftKey) {
            const isIncrease =
                e.key === "+" || e.key === "=" || e.code === "Equal" || e.code === "NumpadAdd";
            const isDecrease =
                e.key === "-" || e.key === "_" || e.code === "Minus" || e.code === "NumpadSubtract";

            if (isIncrease || isDecrease) {
                e.preventDefault();
                const delta = isIncrease ? FONT_STEP : -FONT_STEP;
                if (textEdit) {
                    const nextFontSize = Math.max(
                        MIN_FONT_SIZE,
                        Math.min(MAX_FONT_SIZE, textEdit.fontSize + delta)
                    );
                    setTextEdit({ ...textEdit, fontSize: nextFontSize });
                    engineRef.current?.emitLiveTextPreview(
                        textEdit.shapeId,
                        textValue,
                        textEdit.worldX,
                        textEdit.worldY,
                        nextFontSize,
                        textEdit.fontFamily,
                        textEdit.textAlign
                    );
                }
                return;
            }
        }

        if (e.key === "Escape") {
            e.preventDefault();
            handleCommitText(true);
            return;
        }

        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            handleCommitText(false);
        }
    };

    const getStatusBadge = () => {
        if (admin) {
            if (localAccessMode === "PRIVATE")
                return { text: "Private (Only You)", shortText: "Private", style: "bg-red-500/20 text-red-300 border-red-500/50" };
            if (localAccessMode === "PUBLIC_VIEW")
                return { text: "Public (Read-Only for Guests)", shortText: "Read-Only", style: "bg-blue-500/20 text-blue-300 border-blue-500/50" };
            if (localAccessMode === "PUBLIC_EDIT")
                return { text: "Public (Collaborative)", shortText: "Collab", style: "bg-emerald-500/20 text-emerald-300 border-emerald-500/50" };
        } else {
            if (localAccessMode === "PUBLIC_VIEW")
                return { text: "View Only Mode", shortText: "View Only", style: "bg-amber-500/20 text-amber-300 border-amber-500/50" };
            if (localAccessMode === "PUBLIC_EDIT")
                return { text: "Collaborative Mode", shortText: "Collab", style: "bg-emerald-500/20 text-emerald-300 border-emerald-500/50" };
        }
        return { text: "", shortText: "", style: "" };
    };

    const statusBadge = getStatusBadge();

    if (!admin && localAccessMode === "PRIVATE") {
        return <PrivateCanvasPage errorMessage={"This canvas is private. You must be the owner to view it."} />;
    }

    const lines = textValue.split("\n");
    const lineHeightPx = textEdit ? textEdit.fontSize * zoom * 1.25 : 25;
    const isDrawingTool = !["hand", "selection", "eraser"].includes(currentTool);
    const showPropertiesPanel = !isReadOnly && (selectedShapes.length > 0 || isDrawingTool);

    const canGroup = engineRef.current?.canGroupSelected() ?? false;
    const canUngroup = engineRef.current?.canUngroupSelected() ?? false;
    const allLocked = engineRef.current?.areSelectedLocked() ?? false;

    return (
        <div className="relative w-screen h-[100dvh] overflow-hidden select-none">
            <canvas ref={canvasRef} className="block w-full h-full touch-none" />

            <CanvasContextMenu
                menu={contextMenu}
                isReadOnly={isReadOnly}
                hasSelection={selectedShapes.length > 0}
                hasClipboard={engineRef.current?.hasClipboard() ?? false}
                canGroup={canGroup}
                canUngroup={canUngroup}
                allLocked={allLocked}
                showGrid={showGrid}
                theme={theme}
                onClose={() => setContextMenu(null)}
                onCopy={() => engineRef.current?.copySelected()}
                onPasteHere={(wx, wy) => engineRef.current?.pasteAt(wx, wy)}
                onDuplicate={() => engineRef.current?.duplicateSelected()}
                onGroup={() => engineRef.current?.groupSelected()}
                onUngroup={() => engineRef.current?.ungroupSelected()}
                onToggleLock={() => engineRef.current?.toggleLockSelected()}
                onBringToFront={() => engineRef.current?.bringToFront()}
                onBringForward={() => engineRef.current?.bringForward()}
                onSendBackward={() => engineRef.current?.sendBackward()}
                onSendToBack={() => engineRef.current?.sendToBack()}
                onDelete={() => engineRef.current?.deleteSelected()}
                onSelectAll={() => engineRef.current?.selectAll()}
                onToggleGrid={handleToggleGrid}
                onToggleTheme={handleToggleTheme}
                onResetZoom={() => engineRef.current?.resetZoom()}
                onExportPNG={handleExportPNG}
                onExportJSON={handleExportJSON}
            />

            {followingUserId && (() => {
                const leader = participants.find((p) => p.userId === followingUserId);
                if (!leader) return null;
                return (
                    <button
                        type="button"
                        onClick={() => engineRef.current?.followUser(null)}
                        style={{ borderColor: leader.color }}
                        className="absolute top-14 sm:top-16 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 px-3 py-1 rounded-full bg-neutral-900/95 border text-xs font-mono text-neutral-100 shadow-lg cursor-pointer hover:bg-neutral-800 whitespace-nowrap"
                    >
                        <Eye className="w-3.5 h-3.5" style={{ color: leader.color }} />
                        <span>Following {leader.username}</span>
                        <span className="text-neutral-400 hidden sm:inline">· Click or Esc to stop</span>
                    </button>
                );
            })()}

            {textEdit && (
                <textarea
                    ref={textInputRef}
                    value={textValue}
                    onChange={(e) => handleTextChange(e.target.value)}
                    onBlur={() => handleCommitText(false)}
                    onKeyDown={handleTextKeyDown}
                    style={{
                        position: "fixed",
                        left: `${textEdit.screenX}px`,
                        top: `${textEdit.screenY}px`,
                        width: `${Math.max(
                            48,
                            engineRef.current?.measureTextBoxWidth(
                                textValue,
                                textEdit.fontSize,
                                textEdit.fontFamily
                            ) ?? 120
                        )}px`,
                        fontSize: `${textEdit.fontSize * zoom}px`,
                        lineHeight: `${lineHeightPx}px`,
                        height: `${Math.max(1, lines.length) * lineHeightPx}px`,
                        color: textEdit.color,
                        fontFamily: getFontFamilyCSS(textEdit.fontFamily),
                        textAlign: textEdit.textAlign,
                    }}
                    className={`z-50 bg-transparent border-0 outline-none ring-0 shadow-none focus:outline-none focus:ring-0 resize-none overflow-hidden p-0 m-0 whitespace-pre ${
                        theme === "dark" ? "caret-white" : "caret-neutral-900"
                    }`}
                />
            )}

            <PropertiesPanel
                currentTool={currentTool}
                activeStyle={activeStyle}
                selectedShapes={selectedShapes}
                showPanel={showPropertiesPanel}
                canGroup={canGroup}
                canUngroup={canUngroup}
                onStyleChange={handleStyleChange}
                onBringToFront={() => engineRef.current?.bringToFront()}
                onBringForward={() => engineRef.current?.bringForward()}
                onSendBackward={() => engineRef.current?.sendBackward()}
                onSendToBack={() => engineRef.current?.sendToBack()}
                onDuplicate={() => engineRef.current?.duplicateSelected()}
                onDelete={() => engineRef.current?.deleteSelected()}
                onToggleLock={() => engineRef.current?.toggleLockSelected()}
                onGroup={() => engineRef.current?.groupSelected()}
                onUngroup={() => engineRef.current?.ungroupSelected()}
            />

            {/* Top-left Menu Dropdown + Leave button */}
            <div className="absolute top-3 left-3 sm:top-4 sm:left-4 z-50 flex items-center gap-2">
                <DropdownMenu>
                    <DropdownMenuTrigger
                        className="h-8 w-8 sm:h-9 sm:w-9 rounded-lg bg-neutral-900/95 backdrop-blur-md border border-neutral-800 text-neutral-200 hover:bg-neutral-800 flex items-center justify-center shadow-md cursor-pointer transition-colors"
                        title="Canvas Menu"
                    >
                        <Menu className="w-4 h-4" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="w-52 font-mono text-xs">
                        <DropdownMenuGroup>
                            <DropdownMenuLabel className="text-[11px] text-muted-foreground">
                                Export & Import
                            </DropdownMenuLabel>
                            <DropdownMenuItem onClick={handleExportPNG} className="cursor-pointer gap-2">
                                <ImageIcon className="w-3.5 h-3.5" />
                                Export as PNG
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={handleExportSVG} className="cursor-pointer gap-2">
                                <Download className="w-3.5 h-3.5" />
                                Export as SVG
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={handleExportJSON} className="cursor-pointer gap-2">
                                <FileJson className="w-3.5 h-3.5" />
                                Save Scene (.json)
                            </DropdownMenuItem>
                            {!isReadOnly && (
                                <DropdownMenuItem
                                    onClick={() => fileInputRef.current?.click()}
                                    className="cursor-pointer gap-2"
                                >
                                    <Upload className="w-3.5 h-3.5" />
                                    Import Scene (.json)
                                </DropdownMenuItem>
                            )}
                            <DropdownMenuSeparator />
                            <DropdownMenuLabel className="text-[11px] text-muted-foreground">
                                View
                            </DropdownMenuLabel>
                            <DropdownMenuItem onClick={handleToggleGrid} className="cursor-pointer gap-2">
                                <Grid3X3 className="w-3.5 h-3.5" />
                                {showGrid ? "Hide Grid" : "Show Grid"}
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={handleToggleTheme} className="cursor-pointer gap-2">
                                {theme === "dark" ? (
                                    <Sun className="w-3.5 h-3.5" />
                                ) : (
                                    <Moon className="w-3.5 h-3.5" />
                                )}
                                {theme === "dark" ? "Light Canvas" : "Dark Canvas"}
                            </DropdownMenuItem>
                        </DropdownMenuGroup>
                    </DropdownMenuContent>
                </DropdownMenu>

                <input
                    ref={fileInputRef}
                    type="file"
                    accept=".json,application/json"
                    onChange={handleImportJSON}
                    className="hidden"
                />

                <AlertDialogNew
                    Trigger={"Leave"}
                    Title="Leaving the room"
                    Description="Are you sure that you want to leave the room?"
                    TriggerButtonStyle={
                        "rounded-full cursor-pointer bg-red-800/30 text-red-500 backdrop-blur-2xl hover:text-white hover:bg-red-500 text-xs sm:text-sm px-3 py-1.5"
                    }
                    ActionButtonVariant={"destructive"}
                    onClick={() => router.push("/dashboard")}
                />
            </div>

            {/* Top-right Collaborators + Access Mode Badge */}
            <div className="absolute top-3 right-3 sm:top-4 sm:right-4 z-50 flex gap-2">
                {participants.length > 0 && (
                    <DropdownMenu>
                        <DropdownMenuTrigger
                            className="h-8 sm:h-9 px-2 rounded-full bg-neutral-900/95 backdrop-blur-md border border-neutral-800 hover:bg-neutral-800 flex items-center gap-1.5 shadow-md cursor-pointer transition-all active:scale-95"
                            title="Collaborators — click to follow"
                        >
                            <div className="flex items-center -space-x-2">
                                {participants.slice(0, 3).map((p) => (
                                    <span
                                        key={p.userId}
                                        style={{ backgroundColor: p.color }}
                                        className={`h-6 w-6 rounded-full text-[10px] font-bold text-white flex items-center justify-center border-2 ${
                                            followingUserId === p.userId
                                                ? "border-white ring-1 ring-blue-500"
                                                : "border-neutral-900"
                                        }`}
                                    >
                                        {p.username.slice(0, 1).toUpperCase()}
                                    </span>
                                ))}
                            </div>
                            {participants.length > 3 && (
                                <span className="text-[11px] font-mono text-neutral-400 pr-0.5">
                                    +{participants.length - 3}
                                </span>
                            )}
                            <ChevronDown className="w-3.5 h-3.5 text-neutral-400" />
                        </DropdownMenuTrigger>

                        <DropdownMenuContent align="end" className="w-60 p-1.5">
                            <DropdownMenuGroup>
                                <DropdownMenuLabel className="text-xs font-normal text-muted-foreground text-center py-1.5">
                                    Click on user to follow
                                </DropdownMenuLabel>
                                <DropdownMenuSeparator />
                                <div className="max-h-60 overflow-y-auto space-y-0.5">
                                    {participants.map((p) => {
                                        const isSelf = p.userId === selfUserId;
                                        const isFollowing = followingUserId === p.userId;
                                        return (
                                            <DropdownMenuItem
                                                key={p.userId}
                                                disabled={isSelf}
                                                onClick={() =>
                                                    engineRef.current?.followUser(isFollowing ? null : p.userId)
                                                }
                                                className={`flex items-center justify-between gap-2 px-2 py-2 rounded-md text-xs ${
                                                    isSelf ? "opacity-75 cursor-default" : "cursor-pointer"
                                                } ${isFollowing ? "bg-blue-500/15 text-blue-300" : ""}`}
                                            >
                                                <span className="flex items-center gap-2.5 min-w-0">
                                                    <span
                                                        style={{ backgroundColor: p.color }}
                                                        className="h-6 w-6 shrink-0 rounded-full text-[11px] font-bold text-white flex items-center justify-center"
                                                    >
                                                        {p.username.slice(0, 1).toUpperCase()}
                                                    </span>
                                                    <span className="truncate font-medium">{p.username}</span>
                                                </span>
                                                {isSelf ? (
                                                    <span className="text-[11px] text-muted-foreground shrink-0">
                                                        (You)
                                                    </span>
                                                ) : isFollowing ? (
                                                    <span className="text-[10px] font-mono text-blue-400 shrink-0">
                                                        Following
                                                    </span>
                                                ) : null}
                                            </DropdownMenuItem>
                                        );
                                    })}
                                </div>
                            </DropdownMenuGroup>
                        </DropdownMenuContent>
                    </DropdownMenu>
                )}

                {admin ? (
                    <DropdownMenu>
                        <DropdownMenuTrigger
                            disabled={toggleAccessModeMutation.isPending}
                            className={`group h-8 sm:h-9 px-3 sm:px-4 text-xs sm:text-sm font-mono tracking-tighter rounded-full border shadow-md flex items-center gap-1.5 sm:gap-2 backdrop-blur-sm focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-neutral-400 border-dashed transition-all active:scale-95 ${statusBadge.style}`}
                        >
                            <span className="relative flex h-2 w-2">
                                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-current opacity-60"></span>
                                <span className="relative inline-flex rounded-full h-2 w-2 bg-current"></span>
                            </span>
                            <span className="sm:hidden">
                                {toggleAccessModeMutation.isPending ? "..." : statusBadge.shortText}
                            </span>
                            <span className="hidden sm:inline">
                                {toggleAccessModeMutation.isPending ? "Updating..." : statusBadge.text}
                            </span>
                            <ChevronDown
                                className="w-3.5 h-3.5 sm:w-4 sm:h-4 opacity-60 transition-transform group-data-[popup-open]:rotate-180"
                                aria-hidden="true"
                            />
                        </DropdownMenuTrigger>

                        <DropdownMenuContent align="end" className="w-56 font-mono">
                            <DropdownMenuRadioGroup
                                value={localAccessMode}
                                onValueChange={(value) => {
                                    const newMode = value as AccessMode;
                                    toggleAccessModeMutation.mutate(
                                        { roomId, accessMode: newMode },
                                        {
                                            onSuccess: () => {
                                                setLocalAccessMode(newMode);
                                                sendMessage(
                                                    JSON.stringify({
                                                        type: "access-mode-update",
                                                        payload: { accessMode: newMode },
                                                    })
                                                );
                                            },
                                        }
                                    );
                                }}
                            >
                                <DropdownMenuLabel className="text-xs text-muted-foreground">
                                    Access Mode
                                </DropdownMenuLabel>
                                <DropdownMenuSeparator />
                                <DropdownMenuRadioItem value="PRIVATE" className="text-sm cursor-pointer py-2">
                                    Private (Only You)
                                </DropdownMenuRadioItem>
                                <DropdownMenuRadioItem value="PUBLIC_VIEW" className="text-sm cursor-pointer py-2">
                                    Public (Read-Only)
                                </DropdownMenuRadioItem>
                                <DropdownMenuRadioItem value="PUBLIC_EDIT" className="text-sm cursor-pointer py-2">
                                    Public (Edit)
                                </DropdownMenuRadioItem>
                            </DropdownMenuRadioGroup>
                        </DropdownMenuContent>
                    </DropdownMenu>
                ) : (
                    <div
                        className={`h-8 sm:h-9 px-3 sm:px-4 text-xs sm:text-sm font-mono rounded-full border shadow-md flex items-center gap-1.5 sm:gap-2 backdrop-blur-sm border-dashed ${statusBadge.style}`}
                    >
                        <span className="relative flex h-2 w-2">
                            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-current opacity-60"></span>
                            <span className="relative inline-flex rounded-full h-2 w-2 bg-current"></span>
                        </span>
                        <span className="sm:hidden">{statusBadge.shortText}</span>
                        <span className="hidden sm:inline">{statusBadge.text}</span>
                    </div>
                )}
            </div>

            {/* Responsive Toolbar */}
            <div className="flex items-center gap-1 sm:gap-1.5 absolute bottom-3 md:bottom-auto md:top-3 left-1/2 -translate-x-1/2 z-50 max-w-[calc(100vw-1.5rem)] overflow-x-auto px-2.5 sm:px-3 py-2 bg-neutral-900/95 backdrop-blur-md border border-neutral-800 rounded-xl shadow-lg">
                {tools.map((tool, idx) => (
                    <div key={idx} className="shrink-0">
                        <ToolButton
                            currentTool={currentTool}
                            tool={tool.name}
                            handleToolChange={handleToolChange}
                            disabled={isReadOnly && tool.name !== "hand"}
                        >
                            {tool.icon}
                        </ToolButton>
                    </div>
                ))}
            </div>

            {/* Bottom-left Zoom + Undo/Redo Controls */}
            <div className="absolute bottom-16 left-3 md:bottom-4 md:left-4 z-50 flex items-center gap-2">
                <div className="flex items-center gap-0.5 sm:gap-1 bg-neutral-900/95 backdrop-blur-md border border-neutral-800 rounded-lg px-1.5 sm:px-2 py-1 text-neutral-200 shadow-lg font-mono text-xs">
                    <button
                        onClick={() => engineRef.current?.zoomOut()}
                        className="p-1.5 hover:bg-neutral-800 rounded transition-colors cursor-pointer"
                        title="Zoom Out"
                    >
                        <Minus className="w-3.5 h-3.5" />
                    </button>
                    <button
                        onClick={() => engineRef.current?.resetZoom()}
                        className="px-1.5 sm:px-2 py-1 hover:bg-neutral-800 rounded transition-colors min-w-[3rem] text-center cursor-pointer"
                        title="Reset Zoom (Ctrl+0)"
                    >
                        {Math.round(zoom * 100)}%
                    </button>
                    <button
                        onClick={() => engineRef.current?.zoomIn()}
                        className="p-1.5 hover:bg-neutral-800 rounded transition-colors cursor-pointer"
                        title="Zoom In"
                    >
                        <Plus className="w-3.5 h-3.5" />
                    </button>
                </div>

                {!isReadOnly && (
                    <div className="flex items-center gap-0.5 bg-neutral-900/95 backdrop-blur-md border border-neutral-800 rounded-lg px-1.5 py-1 text-neutral-200 shadow-lg">
                        <button
                            onClick={() => engineRef.current?.undo()}
                            disabled={!canUndo}
                            className="p-1.5 hover:bg-neutral-800 rounded transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                            title="Undo (Ctrl+Z)"
                        >
                            <Undo2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                            onClick={() => engineRef.current?.redo()}
                            disabled={!canRedo}
                            className="p-1.5 hover:bg-neutral-800 rounded transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                            title="Redo (Ctrl+Shift+Z)"
                        >
                            <Redo2 className="w-3.5 h-3.5" />
                        </button>
                    </div>
                )}
            </div>
        </div>
    );
}