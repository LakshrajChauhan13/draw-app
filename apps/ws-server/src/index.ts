import { WebSocket, WebSocketServer } from "ws";
import jwt, { JwtPayload } from "jsonwebtoken";
import { JWT_SECRET_KEY } from "@repo/backend-common/config";
import { client, Prisma } from "@repo/db/client";
import {
    generateOrderKeyBetween,
    Shapes,
    wsClientMessageSchema,
} from "@repo/common/types";

function authenticateUser(token: string): string | null {
    try {
        const decodedInfo = jwt.verify(token, JWT_SECRET_KEY);
        if (!decodedInfo || !(decodedInfo as JwtPayload).userId) {
            return null;
        }
        return (decodedInfo as JwtPayload).userId;
    } catch (err) {
        console.log(err);
        return null;
    }
}

interface RoomData {
    users: Set<WebSocket>;
    userId: Set<string>;
    clock: NodeJS.Timeout | undefined;
}

const rooms = new Map<string, RoomData>();

function formatSceneElement(el: {
    elementId: string;
    data: Prisma.JsonValue;
    orderKey: string;
    version: number;
    isDeleted: boolean;
}): Shapes {
    const raw = (el.data && typeof el.data === "object" ? el.data : {}) as Record<string, unknown>;
    return {
        ...raw,
        id: el.elementId,
        orderKey: el.orderKey,
        version: el.version,
        isDeleted: el.isDeleted,
    } as Shapes;
}

async function fetchAuthoritativeRoomState(roomId: string) {
    const [room, elements] = await Promise.all([
        client.room.findUnique({
            where: { id: roomId },
            select: { revision: true },
        }),
        client.sceneElement.findMany({
            where: { roomId, isDeleted: false },
            orderBy: { orderKey: "asc" },
            select: {
                elementId: true,
                data: true,
                orderKey: true,
                version: true,
                isDeleted: true,
            },
        }),
    ]);

    return {
        roomRevision: room?.revision ?? 0,
        shapes: elements.map(formatSceneElement),
    };
}

function removeSocketFromRoom(
    socket: WebSocket,
    roomId: string,
    userId: string,
    username?: string
) {
    const room = rooms.get(roomId);
    if (!room) return;

    room.users.delete(socket);
    room.userId.delete(userId);

    room.users.forEach((clientSocket) => {
        if (clientSocket.readyState === WebSocket.OPEN && clientSocket !== socket) {
            if (username) {
                clientSocket.send(
                    JSON.stringify({
                        type: "system",
                        message: `${username} has left the room`,
                    })
                );
            }
            clientSocket.send(
                JSON.stringify({
                    type: "cursor-leave",
                    payload: { userId },
                })
            );
            clientSocket.send(
                JSON.stringify({
                    type: "clear-live-preview",
                    payload: { userId },
                })
            );
        }
    });

    if (room.users.size === 0) {
        rooms.delete(roomId);
        console.log(`🧹 Vacant Room ${roomId} unmounted cleanly from in-memory tracking.`);
    }
}

async function startWebSocketServer() {
    let connected = false;
    let retries = 5;

    while (!connected && retries > 0) {
        try {
            await client.$connect();
            connected = true;
            console.log("🔌 Database link secured successfully! Neon is up.");
        } catch {
            retries--;
            console.error(
                `⏳ Neon DB is cold-booting. Retries remaining: ${retries}. Re-trying handshake...`
            );
            await new Promise((resolve) => setTimeout(resolve, 2500));
        }
    }

    if (!connected) {
        console.error("❌ Critical Failure: WebSocket cluster could not bridge to Neon DB.");
        process.exit(1);
    }

    console.log("🚀 WebSocket engine running smoothly on port 8080");

    const wss = new WebSocketServer({ port: 8080 });

    wss.on("connection", (socket: WebSocket, request) => {
        const url = request.url;
        const queryParams = new URLSearchParams(url?.split("?")[1]);
        const rawToken = queryParams.get("token");

        const token =
            rawToken && rawToken !== "null" && rawToken !== "undefined" ? rawToken : null;
        const validUserId = token ? authenticateUser(token) : null;
        const userId = validUserId || `guest_${Math.random().toString(36).substring(2, 9)}`;
        const isGuest = !validUserId;

        let cachedUsername: string | undefined;
        let currentRoomId: string | undefined;

        // Serialize async message processing per socket so DB writes never race
        let messageQueue = Promise.resolve();

        const handleMessage = async (rawMessage: WebSocket.RawData) => {
            try {
                const rawJson = JSON.parse(rawMessage.toString());
                const parsed = wsClientMessageSchema.safeParse(rawJson);

                if (!parsed.success) {
                    if (socket.readyState === WebSocket.OPEN) {
                        socket.send(
                            JSON.stringify({
                                type: "error",
                                code: "INVALID_MESSAGE",
                                message: "Invalid message payload.",
                            })
                        );
                    }
                    return;
                }

                const data = parsed.data;

                if (data.type === "join") {
                    const { roomId, lastKnownRevision } = data.payload;
                    const roomRecord = await client.room.findUnique({
                        where: { id: roomId },
                        select: { id: true, adminId: true, revision: true },
                    });

                    if (!roomRecord) {
                        socket.send(
                            JSON.stringify({
                                type: "error",
                                code: "ROOM_NOT_FOUND",
                                message: "Room not found!",
                            })
                        );
                        return;
                    }

                    // Clean up previous room if this socket switched rooms
                    if (currentRoomId && currentRoomId !== roomId) {
                        removeSocketFromRoom(socket, currentRoomId, userId, cachedUsername);
                    }

                    if (!rooms.has(roomId)) {
                        rooms.set(roomId, {
                            users: new Set(),
                            userId: new Set(),
                            clock: undefined,
                        });
                    }

                    if (!cachedUsername) {
                        if (!isGuest) {
                            const userData = await client.user.findFirst({
                                where: { id: userId },
                                select: { username: true },
                            });
                            cachedUsername = userData?.username || "Authenticated User";
                        } else {
                            cachedUsername = `Guest (${userId.slice(-4)})`;
                        }
                    }

                    const joined = await handleJoin(socket, roomId, userId, cachedUsername);
                    if (!joined) return;
                    currentRoomId = roomId;

                    // Reconnect catch-up: if client is behind, push authoritative snapshot
                    if (
                        lastKnownRevision !== undefined &&
                        lastKnownRevision < roomRecord.revision
                    ) {
                        const state = await fetchAuthoritativeRoomState(roomId);
                        socket.send(
                            JSON.stringify({
                                type: "sync-state",
                                payload: {
                                    roomId,
                                    roomRevision: state.roomRevision,
                                    shapes: state.shapes,
                                },
                            })
                        );
                    }
                    return;
                }

                if (data.type === "sync-request") {
                    const { roomId } = data.payload;
                    if (!currentRoomId || currentRoomId !== roomId) return;
                    const state = await fetchAuthoritativeRoomState(roomId);
                    socket.send(
                        JSON.stringify({
                            type: "sync-state",
                            payload: {
                                roomId,
                                roomRevision: state.roomRevision,
                                shapes: state.shapes,
                            },
                        })
                    );
                    return;
                }

                if (!currentRoomId || !rooms.has(currentRoomId)) return;
                const room = rooms.get(currentRoomId)!;

                if (data.type === "draw") {
                    const incoming = data.payload.shape;

                    const result = await client.$transaction(async (tx) => {
                        const updatedRoom = await tx.room.update({
                            where: { id: currentRoomId! },
                            data: { revision: { increment: 1 } },
                            select: { revision: true },
                        });

                        let orderKey = incoming.orderKey;
                        if (!orderKey) {
                            const topElement = await tx.sceneElement.findFirst({
                                where: { roomId: currentRoomId!, isDeleted: false },
                                orderBy: { orderKey: "desc" },
                                select: { orderKey: true },
                            });
                            orderKey = generateOrderKeyBetween(topElement?.orderKey ?? null, null);
                        }

                        const existing = await tx.sceneElement.findUnique({
                            where: {
                                roomId_elementId: {
                                    roomId: currentRoomId!,
                                    elementId: incoming.id,
                                },
                            },
                            select: { version: true },
                        });

                        const nextVersion = (existing?.version ?? 0) + 1;
                        const persistedShape: Shapes = {
                            ...incoming,
                            orderKey,
                            version: nextVersion,
                            isDeleted: false,
                        };

                        await tx.sceneElement.upsert({
                            where: {
                                roomId_elementId: {
                                    roomId: currentRoomId!,
                                    elementId: incoming.id,
                                },
                            },
                            create: {
                                elementId: incoming.id,
                                roomId: currentRoomId!,
                                type: incoming.type,
                                data: persistedShape as unknown as Prisma.InputJsonValue,
                                orderKey,
                                version: nextVersion,
                                revision: updatedRoom.revision,
                                isDeleted: false,
                                updatedBy: validUserId,
                            },
                            update: {
                                type: incoming.type,
                                data: persistedShape as unknown as Prisma.InputJsonValue,
                                orderKey,
                                version: nextVersion,
                                revision: updatedRoom.revision,
                                isDeleted: false,
                                updatedBy: validUserId,
                            },
                        });

                        return { persistedShape, roomRevision: updatedRoom.revision };
                    });

                    room.users.forEach((clientSocket) => {
                        if (clientSocket !== socket && clientSocket.readyState === WebSocket.OPEN) {
                            clientSocket.send(
                                JSON.stringify({
                                    type: "received",
                                    payload: {
                                        drawing: result.persistedShape,
                                        roomRevision: result.roomRevision,
                                    },
                                })
                            );
                        }
                    });

                    if (data.opId && socket.readyState === WebSocket.OPEN) {
                        socket.send(
                            JSON.stringify({
                                type: "ack",
                                payload: {
                                    opId: data.opId,
                                    roomRevision: result.roomRevision,
                                    shapeId: result.persistedShape.id,
                                    version: result.persistedShape.version,
                                },
                            })
                        );
                    }
                    return;
                }

                if (data.type === "update-shape") {
                    const incoming = data.payload.shape;

                    const result = await client.$transaction(async (tx) => {
                        const existing = await tx.sceneElement.findUnique({
                            where: {
                                roomId_elementId: {
                                    roomId: currentRoomId!,
                                    elementId: incoming.id,
                                },
                            },
                        });

                        if (!existing || existing.isDeleted) {
                            return { status: "missing" as const };
                        }

                        // Reject stale writes if server already has a newer version
                        if (incoming.version !== undefined && existing.version > incoming.version) {
                            return {
                                status: "conflict" as const,
                                authoritative: formatSceneElement(existing),
                            };
                        }

                        const updatedRoom = await tx.room.update({
                            where: { id: currentRoomId! },
                            data: { revision: { increment: 1 } },
                            select: { revision: true },
                        });

                        const nextVersion = existing.version + 1;
                        const orderKey = incoming.orderKey ?? existing.orderKey;
                        const persistedShape: Shapes = {
                            ...incoming,
                            orderKey,
                            version: nextVersion,
                            isDeleted: false,
                        };

                        await tx.sceneElement.update({
                            where: { id: existing.id },
                            data: {
                                type: incoming.type,
                                data: persistedShape as unknown as Prisma.InputJsonValue,
                                orderKey,
                                version: nextVersion,
                                revision: updatedRoom.revision,
                                updatedBy: validUserId,
                            },
                        });

                        return {
                            status: "ok" as const,
                            persistedShape,
                            roomRevision: updatedRoom.revision,
                        };
                    });

                    if (result.status === "conflict") {
                        // Send authoritative version back so the stale client reconciles
                        if (socket.readyState === WebSocket.OPEN) {
                            socket.send(
                                JSON.stringify({
                                    type: "shape-updated",
                                    payload: { shape: result.authoritative },
                                })
                            );
                        }
                        return;
                    }

                    if (result.status !== "ok") return;

                    room.users.forEach((clientSocket) => {
                        if (clientSocket !== socket && clientSocket.readyState === WebSocket.OPEN) {
                            clientSocket.send(
                                JSON.stringify({
                                    type: "shape-updated",
                                    payload: {
                                        shape: result.persistedShape,
                                        roomRevision: result.roomRevision,
                                    },
                                })
                            );
                        }
                    });

                    if (data.opId && socket.readyState === WebSocket.OPEN) {
                        socket.send(
                            JSON.stringify({
                                type: "ack",
                                payload: {
                                    opId: data.opId,
                                    roomRevision: result.roomRevision,
                                    shapeId: result.persistedShape.id,
                                    version: result.persistedShape.version,
                                },
                            })
                        );
                    }
                    return;
                }

                if (data.type === "shape-moving") {
                    const movingShape = data.payload.shape;
                    room.users.forEach((clientSocket) => {
                        if (clientSocket !== socket && clientSocket.readyState === WebSocket.OPEN) {
                            clientSocket.send(
                                JSON.stringify({
                                    type: "shape-updated",
                                    payload: { shape: movingShape },
                                })
                            );
                        }
                    });
                    return;
                }

                if (data.type === "reorder-shape") {
                    const { shapeId, orderKey, expectedVersion } = data.payload;

                    const result = await client.$transaction(async (tx) => {
                        const existing = await tx.sceneElement.findUnique({
                            where: {
                                roomId_elementId: {
                                    roomId: currentRoomId!,
                                    elementId: shapeId,
                                },
                            },
                        });

                        if (!existing || existing.isDeleted) return null;
                        if (expectedVersion !== undefined && existing.version > expectedVersion) {
                            return null;
                        }

                        const updatedRoom = await tx.room.update({
                            where: { id: currentRoomId! },
                            data: { revision: { increment: 1 } },
                            select: { revision: true },
                        });

                        const nextVersion = existing.version + 1;
                        const updatedData = {
                            ...(existing.data as Record<string, unknown>),
                            orderKey,
                            version: nextVersion,
                        };

                        await tx.sceneElement.update({
                            where: { id: existing.id },
                            data: {
                                orderKey,
                                version: nextVersion,
                                revision: updatedRoom.revision,
                                data: updatedData as Prisma.InputJsonValue,
                                updatedBy: validUserId,
                            },
                        });

                        return { nextVersion, roomRevision: updatedRoom.revision };
                    });

                    if (!result) return;

                    room.users.forEach((clientSocket) => {
                        if (clientSocket !== socket && clientSocket.readyState === WebSocket.OPEN) {
                            clientSocket.send(
                                JSON.stringify({
                                    type: "shape-reordered",
                                    payload: {
                                        shapeId,
                                        orderKey,
                                        version: result.nextVersion,
                                        roomRevision: result.roomRevision,
                                    },
                                })
                            );
                        }
                    });

                    if (data.opId && socket.readyState === WebSocket.OPEN) {
                        socket.send(
                            JSON.stringify({
                                type: "ack",
                                payload: {
                                    opId: data.opId,
                                    roomRevision: result.roomRevision,
                                    shapeId,
                                    version: result.nextVersion,
                                },
                            })
                        );
                    }
                    return;
                }

                if (data.type === "delete-shape") {
                    const { shapeId } = data.payload;

                    const result = await client.$transaction(async (tx) => {
                        const existing = await tx.sceneElement.findUnique({
                            where: {
                                roomId_elementId: {
                                    roomId: currentRoomId!,
                                    elementId: shapeId,
                                },
                            },
                            select: { id: true, version: true, isDeleted: true },
                        });

                        if (!existing || existing.isDeleted) return null;

                        const updatedRoom = await tx.room.update({
                            where: { id: currentRoomId! },
                            data: { revision: { increment: 1 } },
                            select: { revision: true },
                        });

                        const nextVersion = existing.version + 1;
                        await tx.sceneElement.update({
                            where: { id: existing.id },
                            data: {
                                isDeleted: true,
                                version: nextVersion,
                                revision: updatedRoom.revision,
                                updatedBy: validUserId,
                            },
                        });

                        return { nextVersion, roomRevision: updatedRoom.revision };
                    });

                    if (!result) return;

                    room.users.forEach((clientSocket) => {
                        if (clientSocket !== socket && clientSocket.readyState === WebSocket.OPEN) {
                            clientSocket.send(
                                JSON.stringify({
                                    type: "shape-deleted",
                                    payload: {
                                        shapeId,
                                        roomRevision: result.roomRevision,
                                    },
                                })
                            );
                        }
                    });

                    if (data.opId && socket.readyState === WebSocket.OPEN) {
                        socket.send(
                            JSON.stringify({
                                type: "ack",
                                payload: {
                                    opId: data.opId,
                                    roomRevision: result.roomRevision,
                                    shapeId,
                                    version: result.nextVersion,
                                },
                            })
                        );
                    }
                    return;
                }

                if (data.type === "clear-canvas") {
                    const roomRevision = await client.$transaction(async (tx) => {
                        const updatedRoom = await tx.room.update({
                            where: { id: currentRoomId! },
                            data: { revision: { increment: 1 } },
                            select: { revision: true },
                        });

                        await tx.sceneElement.updateMany({
                            where: { roomId: currentRoomId!, isDeleted: false },
                            data: {
                                isDeleted: true,
                                revision: updatedRoom.revision,
                                updatedBy: validUserId,
                            },
                        });

                        return updatedRoom.revision;
                    });

                    room.users.forEach((clientSocket) => {
                        if (clientSocket !== socket && clientSocket.readyState === WebSocket.OPEN) {
                            clientSocket.send(
                                JSON.stringify({
                                    type: "canvas-cleared",
                                    payload: { roomRevision },
                                })
                            );
                        }
                    });

                    if (data.opId && socket.readyState === WebSocket.OPEN) {
                        socket.send(
                            JSON.stringify({
                                type: "ack",
                                payload: { opId: data.opId, roomRevision },
                            })
                        );
                    }
                    return;
                }

                if (data.type === "draw-preview") {
                    const previewShape = data.payload.previewShape;
                    room.users.forEach((clientSocket) => {
                        if (clientSocket !== socket && clientSocket.readyState === WebSocket.OPEN) {
                            clientSocket.send(
                                JSON.stringify({
                                    type: "live-preview-update",
                                    payload: { userId, previewShape },
                                })
                            );
                        }
                    });
                    return;
                }

                if (data.type === "clear-preview") {
                    room.users.forEach((clientSocket) => {
                        if (clientSocket !== socket && clientSocket.readyState === WebSocket.OPEN) {
                            clientSocket.send(
                                JSON.stringify({
                                    type: "clear-live-preview",
                                    payload: { userId },
                                })
                            );
                        }
                    });
                    return;
                }

                if (data.type === "access-mode-update") {
                    const newMode = data.payload.accessMode;
                    room.users.forEach((clientSocket) => {
                        if (clientSocket !== socket && clientSocket.readyState === WebSocket.OPEN) {
                            clientSocket.send(
                                JSON.stringify({
                                    type: "access-mode-update",
                                    payload: { accessMode: newMode },
                                })
                            );
                        }
                    });
                    return;
                }

                if (data.type === "cursor-move") {
                    room.users.forEach((clientSocket) => {
                        if (clientSocket !== socket && clientSocket.readyState === WebSocket.OPEN) {
                            clientSocket.send(
                                JSON.stringify({
                                    type: "cursor-update",
                                    payload: {
                                        userId,
                                        username: cachedUsername || "Guest",
                                        x: data.payload.x,
                                        y: data.payload.y,
                                    },
                                })
                            );
                        }
                    });
                }
            } catch (err) {
                console.error("error occurred --------->", err);
                if (socket.readyState === WebSocket.OPEN) {
                    socket.send(
                        JSON.stringify({
                            type: "error",
                            message: "Server is waking up, try again in a moment",
                        })
                    );
                }
            }
        };

        socket.on("message", (rawMessage) => {
            messageQueue = messageQueue.then(() => handleMessage(rawMessage));
        });

        socket.on("close", () => {
            if (currentRoomId && rooms.has(currentRoomId)) {
                console.log(`${userId} left the room`);
                removeSocketFromRoom(socket, currentRoomId, userId, cachedUsername);
            }
        });
    });
}

async function handleJoin(
    socket: WebSocket,
    roomId: string,
    userId: string,
    username: string
): Promise<boolean> {
    const room = rooms.get(roomId);
    if (!room) return false;

    const isAlreadyInRoom = room.users.has(socket);

    if (!isAlreadyInRoom) {
        if (room.users.size < 10) {
            room.users.add(socket);
            room.userId.add(userId);
        } else {
            socket.send(
                JSON.stringify({
                    type: "error",
                    payload: { roomId },
                    message: "Room is full (Max 10 allowed)",
                })
            );
            return false;
        }
    }

    socket.send(
        JSON.stringify({
            type: "joined",
            payload: { roomId },
            roomUserCount: room.users.size,
        })
    );

    if (!isAlreadyInRoom) {
        const systemObj = {
            type: "system",
            message: `${username} has joined!`,
            userId,
            id: Math.random().toString(36).substring(2, 9),
            roomUserCount: room.users.size,
        };

        room.users.forEach((clientSocket) => {
            if (clientSocket.readyState === WebSocket.OPEN && clientSocket !== socket) {
                clientSocket.send(JSON.stringify(systemObj));
            }
        });
    }

    if (room.clock) {
        clearTimeout(room.clock);
        room.clock = undefined;
    }

    return true;
}

startWebSocketServer();