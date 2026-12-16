"use client";

import { CanvasEngine, Shapes } from "@/draw";
import { useEffect, useRef, useState } from "react";
import { SendMessage } from "react-use-websocket";
import { CircleIcon, LineIcon, RectIcon, TriangleIcon } from "@/icons/icons";
import ToolButton from "./ShapesButton";
import { toast } from "sonner";
import { AccessMode } from "./RoomCanvas";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuLabel,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useToggleModeAccess } from "../hooks/useToggleAccessModeMutation";
import { PrivateCanvasPage } from "./PrivateCanvasPage";
import { ChevronDown, Hand, Minus, MousePointer2, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { AlertDialogNew } from "./AlertDialogNew";

export type ShapeType = "hand" | "selection" | "rect" | "line" | "circle" | "triangle";

type toolType = {
    name: ShapeType;
    icon: React.ReactNode;
};

export function Canvas({
    roomId,
    sendMessage,
    lastMessage,
    gotExistingShapes,
    accessMode,
    admin,
}: {
    roomId: string;
    sendMessage: SendMessage;
    lastMessage: MessageEvent<any> | null;
    gotExistingShapes: Shapes[];
    accessMode: AccessMode;
    admin: boolean;
}) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const engineRef = useRef<CanvasEngine | null>(null);

    const [currentTool, setCurrentTool] = useState<ShapeType>("rect");
    const [zoom, setZoom] = useState<number>(1);
    const [localAccessMode, setLocalAccessMode] = useState<AccessMode>(accessMode);

    const { toggleAccessModeMutation } = useToggleModeAccess();
    const router = useRouter();

    const isReadOnly = !admin && localAccessMode === "PUBLIC_VIEW";

    const tools: toolType[] = [
        { name: "hand", icon: <Hand className="w-4 h-4" /> },
        { name: "selection", icon: <MousePointer2 className="w-4 h-4" /> },
        { name: "circle", icon: <CircleIcon /> },
        { name: "line", icon: <LineIcon /> },
        { name: "rect", icon: <RectIcon /> },
        { name: "triangle", icon: <TriangleIcon /> },
    ];

    // 1. Mount CanvasEngine & join room once
    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;

        sendMessage(
            JSON.stringify({
                type: "join",
                payload: { roomId },
            })
        );

        const engine = new CanvasEngine(
            canvas,
            sendMessage,
            gotExistingShapes,
            currentTool,
            isReadOnly,
            (newScale) => setZoom(newScale)
        );
        engineRef.current = engine;

        return () => {
            engine.destroy();
            engineRef.current = null;
        };
        // Intentionally only re-init on room/socket change so pan/zoom isn't reset
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [roomId, sendMessage]);

    // 2. Sync read-only changes without resetting pan/zoom
    useEffect(() => {
        engineRef.current?.setReadOnly(isReadOnly);
    }, [isReadOnly]);

    // 3. Handle incoming WebSocket events through CanvasEngine
    useEffect(() => {
        if (!lastMessage) return;

        try {
            const data = JSON.parse(lastMessage.data);

            if (data.type === "access-mode-update" && data.payload.accessMode) {
                setLocalAccessMode(data.payload.accessMode);
            }

            const engine = engineRef.current;
            if (!engine) return;

            if (data.type === "received" && data.payload.drawing) {
                engine.addRemoteShape(data.payload.drawing);
            }

            if (data.type === "shape-updated" && data.payload.shape) {
                engine.updateRemoteShape(data.payload.shape);
            }

            if (data.type === "shape-deleted" && data.payload.shapeId) {
                engine.deleteRemoteShape(data.payload.shapeId);
            }

            if (data.type === "live-preview-update" && data.payload.previewShape) {
                engine.setCollaboratorPreview(data.payload.previewShape);
            }

            if (data.type === "clear-live-preview") {
                engine.setCollaboratorPreview(null);
            }

            if (data.type === "system") {
                toast.message(data.message);
            }
        } catch (error) {
            console.error("Payload synchronization error exception:", error);
        }
    }, [lastMessage]);

    const handleToolChange = (tool: ShapeType) => {
        setCurrentTool(tool);
        engineRef.current?.setTool(tool);
    };

    const getStatusBadge = () => {
        if (admin) {
            if (localAccessMode === "PRIVATE")
                return { text: "Private (Only You)", style: "bg-red-500/20 text-red-300 border-red-500/50" };
            if (localAccessMode === "PUBLIC_VIEW")
                return { text: "Public (Read-Only for Guests)", style: "bg-blue-500/20 text-blue-300 border-blue-500/50" };
            if (localAccessMode === "PUBLIC_EDIT")
                return { text: "Public (Collaborative)", style: "bg-emerald-500/20 text-emerald-300 border-emerald-500/50" };
        } else {
            if (localAccessMode === "PUBLIC_VIEW")
                return { text: "View Only Mode", style: "bg-amber-500/20 text-amber-300 border-amber-500/50" };
            if (localAccessMode === "PUBLIC_EDIT")
                return { text: "Collaborative Mode", style: "bg-emerald-500/20 text-emerald-300 border-emerald-500/50" };
        }
        return { text: "", style: "" };
    };

    const statusBadge = getStatusBadge();

    if (!admin && localAccessMode === "PRIVATE") {
        return <PrivateCanvasPage errorMessage={"This canvas is private. You must be the owner to view it."} />;
    }

    return (
        <div className="relative w-screen h-screen overflow-hidden">
            <canvas ref={canvasRef} className="block w-full h-full" />

            {/* Top-left Leave button */}
            <div className="absolute top-4 left-4 z-50">
                <AlertDialogNew
                    Trigger={"Leave"}
                    Title="Leaving the room"
                    Description="Are you sure that you want to leave the room?"
                    TriggerButtonStyle={
                        "rounded-full cursor-pointer bg-red-800/30 text-red-500 backdrop-blur-2xl hover:text-white hover:bg-red-500 text-sm px-3 py-1.5"
                    }
                    ActionButtonVariant={"destructive"}
                    onClick={() => router.push("/dashboard")}
                />
            </div>

            {/* Top-right Access Mode Badge */}
            <div className="absolute top-4 right-4 z-50 flex gap-2">
                {admin ? (
                    <DropdownMenu>
                        <DropdownMenuTrigger
                            disabled={toggleAccessModeMutation.isPending}
                            className={`group h-8 px-4 py-5 text-sm font-mono tracking-tighter rounded-full border shadow-md flex items-center gap-2 backdrop-blur-sm focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-neutral-400 border-dashed transition-all active:scale-95 ${statusBadge.style}`}
                        >
                            <span className="relative flex h-2 w-2 mr-1">
                                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-current opacity-60"></span>
                                <span className="relative inline-flex rounded-full h-2 w-2 bg-current"></span>
                            </span>
                            {toggleAccessModeMutation.isPending ? "Updating..." : statusBadge.text}
                            <ChevronDown
                                className="w-4 h-4 ml-1 opacity-60 transition-transform group-data-[popup-open]:rotate-180"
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
                        className={`h-10 px-4 text-sm font-mono rounded-full border shadow-md flex items-center gap-2 backdrop-blur-sm border-dashed ${statusBadge.style}`}
                    >
                        <span className="relative flex h-2 w-2 mr-1">
                            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-current opacity-60"></span>
                            <span className="relative inline-flex rounded-full h-2 w-2 bg-current"></span>
                        </span>
                        {statusBadge.text}
                    </div>
                )}
            </div>

            {/* Top-center Toolbar */}
            <div className="flex gap-2 absolute top-2 left-1/2 -translate-x-1/2 z-50 px-4 py-3 bg-neutral-900 rounded shadow-lg">
                {tools.map((tool, idx) => (
                    <ToolButton
                        key={idx}
                        currentTool={currentTool}
                        tool={tool.name}
                        handleToolChange={handleToolChange}
                        // Hand tool stays enabled even in read-only mode so guests can pan
                        disabled={isReadOnly && tool.name !== "hand"}
                    >
                        {tool.icon}
                    </ToolButton>
                ))}
            </div>

            {/* Bottom-left Zoom Controls (Excalidraw style) */}
            <div className="absolute bottom-4 left-4 z-50 flex items-center gap-1 bg-neutral-900 border border-neutral-800 rounded-lg px-2 py-1 text-neutral-200 shadow-lg font-mono text-xs">
                <button
                    onClick={() => engineRef.current?.zoomOut()}
                    className="p-1.5 hover:bg-neutral-800 rounded transition-colors cursor-pointer"
                    title="Zoom Out"
                >
                    <Minus className="w-3.5 h-3.5" />
                </button>
                <button
                    onClick={() => engineRef.current?.resetZoom()}
                    className="px-2 py-1 hover:bg-neutral-800 rounded transition-colors min-w-[3.25rem] text-center cursor-pointer"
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
        </div>
    );
}