"use client";

import { useEffect, useState } from "react";
import { useGlobalWebSocket } from "@/ContextAPI/WebSocketContextProvider";
import { ReadyState } from "react-use-websocket";
import { Canvas } from "./Canvas";
import { Shapes } from "@/draw";

export type AccessMode = "PRIVATE" | "PUBLIC_VIEW" | "PUBLIC_EDIT";

export function RoomCanvas({ roomId, gotExistingShapes, accessMode, admin, initialRevision }: {
    roomId: string;
    gotExistingShapes: Shapes[];
    accessMode: AccessMode;
    admin: boolean;
    initialRevision: number;
}) {
    const { sendMessage, lastMessage, readyState } = useGlobalWebSocket();
    const [hasConnectedOnce, setHasConnectedOnce] = useState(false);

    useEffect(() => {
        if (readyState === ReadyState.OPEN) {
            setHasConnectedOnce(true);
        }
    }, [readyState]);

    // Before first connection succeeds, show a responsive full-viewport status screen
    if (!hasConnectedOnce && readyState !== ReadyState.OPEN) {
        const statusText =
            readyState === ReadyState.CONNECTING
                ? "Connecting to the server..."
                : readyState === ReadyState.CLOSING
                  ? "Connection is closing..."
                  : readyState === ReadyState.CLOSED
                    ? "Connection closed. Retrying..."
                    : "Initializing connection...";

        return (
            <div className="h-[100dvh] w-screen px-4 flex flex-col justify-center items-center gap-3 text-center bg-neutral-950 text-neutral-200 font-sans">
                <div className="h-6 w-6 rounded-full border-2 border-neutral-600 border-t-blue-500 animate-spin" />
                <p className="text-base sm:text-xl font-medium">{statusText}</p>
            </div>
        );
    }

    // Once connected, keep <Canvas /> mounted across reconnects so pan/zoom & undo survive
    return (
        <div className="relative h-[100dvh] w-screen overflow-hidden">
            <Canvas
                roomId={roomId}
                sendMessage={sendMessage}
                lastMessage={lastMessage}
                gotExistingShapes={gotExistingShapes}
                accessMode={accessMode}
                admin={admin}
                initialRevision={initialRevision}
                readyState={readyState}
            />

            {readyState !== ReadyState.OPEN && (
                <div className="fixed top-14 sm:top-16 left-1/2 -translate-x-1/2 z-[90] px-3.5 py-1.5 rounded-full bg-amber-500/20 border border-amber-500/50 text-amber-200 text-xs sm:text-sm font-mono backdrop-blur-md shadow-lg whitespace-nowrap">
                    {readyState === ReadyState.CONNECTING
                        ? "Reconnecting to room..."
                        : "Connection lost — attempting reconnect..."}
                </div>
            )}
        </div>
    );
}