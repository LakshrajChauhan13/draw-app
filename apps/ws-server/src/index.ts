import { RawData, WebSocket, WebSocketServer } from "ws";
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

const ADJECTIVES = [
    "Velvety", "Calm", "Swift", "Misty", "Bright", "Clever", "Gentle", "Bold",
    "Cosmic", "Nimble", "Sunny", "Silver", "Warm", "Crisp", "Lively", "Steady",
];

const ANIMALS = [
    "Wildcat", "Echidna", "Falcon", "Otter", "Panda", "Fox", "Dolphin", "Lynx",
    "Koala", "Robin", "Badger", "Heron", "Ocelot", "Puffin", "Gecko", "Wolf",
];

function generateGuestName(): string {
    const adj = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)]!;
    const animal = ANIMALS[Math.floor(Math.random() * ANIMALS.length)]!;
    return `${adj} ${animal}`;
}

interface RoomData {
    users: Set<WebSocket>;
    userId: Set<string>;
    clock: NodeJS.Timeout | undefined;
    revision: number;
    lastOrderKey: string | null;
    dbQueue: Promise<void>;
    userMeta: Map<WebSocket, { userId: string; username: string }>;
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

function enqueueRoomDbWrite(room: RoomData, task: () => Promise<void>) {
    room.dbQueue = room.dbQueue
        .then(task)
        .catch((err) => {
            console.error("⚠️ Background DB write failed:", err);
        });
}

async function fetchAuthoritativeRoomState(roomId: string) {
    const existingRoom = rooms.get(roomId);
    // Wait for any in-flight background writes so reconnect snapshot is 100% up-to-date
    if (existingRoom) {
        await existingRoom.dbQueue;
    }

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

function broadcastToOthers(room: RoomData, sender: WebSocket, payload: unknown) {
    const serialized = JSON.stringify(payload);
    room.users.forEach((clientSocket) => {
        if (clientSocket !== sender && clientSocket.readyState === WebSocket.OPEN) {
            clientSocket.send(serialized);
        }
    });
}

function broadcastRoomUsers(room: RoomData) {
    const unique = new Map<string, { userId: string; username: string }>();
    room.userMeta.forEach((meta) => {
        unique.set(meta.userId, meta);
    });
    const payload = JSON.stringify({
        type: "room-users",
        payload: { users: Array.from(unique.values()) },
    });
    room.users.forEach((clientSocket) => {
        if (clientSocket.readyState === WebSocket.OPEN) {
            clientSocket.send(payload);
        }
    });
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
    room.userMeta.delete(socket);
    broadcastRoomUsers(room);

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
        // Let any queued DB writes finish before unmounting
        room.dbQueue.finally(() => {
            const current = rooms.get(roomId);
            if (current && current.users.size === 0) {
                rooms.delete(roomId);
                console.log(`🧹 Vacant Room ${roomId} unmounted cleanly from in-memory tracking.`);
            }
        });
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

        const handleMessage = async (rawMessage: RawData) => {
            try {
                const rawJson = JSON.parse(rawMessage.toString());
                const parsed = wsClientMessageSchema.safeParse(rawJson);

                if (!parsed.success) {
                    console.warn("❌ Rejected WS message:", rawJson?.type, parsed.error.flatten());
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

                // --- FAST PATH: Ephemeral events (zero DB wait, zero queue blocking) ---
                if (currentRoomId && rooms.has(currentRoomId)) {
                    const room = rooms.get(currentRoomId)!;

                    if (data.type === "cursor-move") {
                        broadcastToOthers(room, socket, {
                            type: "cursor-update",
                            payload: {
                                userId,
                                username: cachedUsername || "Guest",
                                x: data.payload.x,
                                y: data.payload.y,
                                viewport: data.payload.viewport,
                            },
                        });
                        return;
                    }

                    if (data.type === "presence-update") {
                        broadcastToOthers(room, socket, {
                            type: "presence-update",
                            payload: {
                                userId,
                                username: cachedUsername || "Guest",
                                ...data.payload,
                            },
                        });
                        return;
                    }

                    if (data.type === "draw-preview") {
                        broadcastToOthers(room, socket, {
                            type: "live-preview-update",
                            payload: { userId, previewShape: data.payload.previewShape },
                        });
                        return;
                    }

                    if (data.type === "clear-preview") {
                        broadcastToOthers(room, socket, {
                            type: "clear-live-preview",
                            payload: { userId },
                        });
                        return;
                    }

                    if (data.type === "shape-moving") {
                        broadcastToOthers(room, socket, {
                            type: "shape-updated",
                            payload: { shape: data.payload.shape },
                        });
                        return;
                    }

                    if (data.type === "shapes-moving") {
                        broadcastToOthers(room, socket, {
                            type: "shapes-updated",
                            payload: { shapes: data.payload.shapes },
                        });
                        return;
                    }
                }

                // --- ROOM LIFECYCLE & SYNC ---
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

                    if (currentRoomId && currentRoomId !== roomId) {
                        removeSocketFromRoom(socket, currentRoomId, userId, cachedUsername);
                    }

                    if (!rooms.has(roomId)) {
                        const topElement = await client.sceneElement.findFirst({
                            where: { roomId, isDeleted: false },
                            orderBy: { orderKey: "desc" },
                            select: { orderKey: true },
                        });
                        rooms.set(roomId, {
                            users: new Set(),
                            userId: new Set(),
                            clock: undefined,
                            revision: roomRecord.revision,
                            lastOrderKey: topElement?.orderKey ?? null,
                            dbQueue: Promise.resolve(),
                            userMeta: new Map(),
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
                            cachedUsername = generateGuestName();
                        }
                    }

                    const joined = await handleJoin(socket, roomId, userId, cachedUsername);
                    if (!joined) return;
                    currentRoomId = roomId;

                    const activeRoom = rooms.get(roomId)!;
                    if (
                        lastKnownRevision !== undefined &&
                        lastKnownRevision < activeRoom.revision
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
                const roomId = currentRoomId;
                const room = rooms.get(roomId)!;

                // --- MUTATIONS: Broadcast immediately, persist in batched per-room DB queue ---

                if (data.type === "draw") {
                    const incoming = data.payload.shape;
                    const orderKey =
                        incoming.orderKey ?? generateOrderKeyBetween(room.lastOrderKey, null);
                    if (!room.lastOrderKey || orderKey > room.lastOrderKey) {
                        room.lastOrderKey = orderKey;
                    }

                    room.revision += 1;
                    const nextRevision = room.revision;
                    const nextVersion = (incoming.version ?? 0) + 1;
                    const shapeToBroadcast: Shapes = {
                        ...incoming,
                        orderKey,
                        version: nextVersion,
                        isDeleted: false,
                    };

                    // 1. Instant broadcast (0ms DB wait)
                    broadcastToOthers(room, socket, {
                        type: "received",
                        payload: {
                            drawing: shapeToBroadcast,
                            roomRevision: nextRevision,
                        },
                    });

                    // 2. Single batched round-trip to Neon in the background
                    enqueueRoomDbWrite(room, async () => {
                        const [updatedRoom, savedElement] = await client.$transaction([
                            client.room.update({
                                where: { id: roomId },
                                data: { revision: { increment: 1 } },
                                select: { revision: true },
                            }),
                            client.sceneElement.upsert({
                                where: {
                                    roomId_elementId: {
                                        roomId,
                                        elementId: incoming.id,
                                    },
                                },
                                create: {
                                    elementId: incoming.id,
                                    roomId,
                                    type: incoming.type,
                                    data: shapeToBroadcast as unknown as Prisma.InputJsonValue,
                                    orderKey,
                                    version: 1,
                                    revision: nextRevision,
                                    isDeleted: false,
                                    updatedBy: validUserId,
                                },
                                update: {
                                    type: incoming.type,
                                    data: shapeToBroadcast as unknown as Prisma.InputJsonValue,
                                    orderKey,
                                    version: { increment: 1 },
                                    revision: nextRevision,
                                    isDeleted: false,
                                    updatedBy: validUserId,
                                },
                                select: { version: true },
                            }),
                        ]);

                        if (data.opId && socket.readyState === WebSocket.OPEN) {
                            socket.send(
                                JSON.stringify({
                                    type: "ack",
                                    payload: {
                                        opId: data.opId,
                                        roomRevision: updatedRoom.revision,
                                        shapeId: incoming.id,
                                        version: savedElement.version,
                                    },
                                })
                            );
                        }
                    });
                    return;
                }

                if (data.type === "update-shape") {
                    const incoming = data.payload.shape;
                    room.revision += 1;
                    const nextRevision = room.revision;
                    const nextVersion = (incoming.version ?? 0) + 1;
                    const shapeToBroadcast: Shapes = {
                        ...incoming,
                        version: nextVersion,
                        isDeleted: false,
                    };

                    // 1. Instant broadcast
                    broadcastToOthers(room, socket, {
                        type: "shape-updated",
                        payload: {
                            shape: shapeToBroadcast,
                            roomRevision: nextRevision,
                        },
                    });

                    // 2. Batched DB write
                    enqueueRoomDbWrite(room, async () => {
                        const [updatedRoom] = await client.$transaction([
                            client.room.update({
                                where: { id: roomId },
                                data: { revision: { increment: 1 } },
                                select: { revision: true },
                            }),
                            client.sceneElement.updateMany({
                                where: {
                                    roomId,
                                    elementId: incoming.id,
                                    isDeleted: false,
                                },
                                data: {
                                    type: incoming.type,
                                    data: shapeToBroadcast as unknown as Prisma.InputJsonValue,
                                    ...(incoming.orderKey ? { orderKey: incoming.orderKey } : {}),
                                    version: { increment: 1 },
                                    revision: nextRevision,
                                    updatedBy: validUserId,
                                },
                            }),
                        ]);

                        if (data.opId && socket.readyState === WebSocket.OPEN) {
                            socket.send(
                                JSON.stringify({
                                    type: "ack",
                                    payload: {
                                        opId: data.opId,
                                        roomRevision: updatedRoom.revision,
                                        shapeId: incoming.id,
                                        version: nextVersion,
                                    },
                                })
                            );
                        }
                    });
                    return;
                }

                // FIX 2: Moved OUTSIDE "update-shape" as its own top-level handler
                if (data.type === "update-shapes") {
                    const incomingShapes = data.payload.shapes;
                    room.revision += 1;
                    const nextRevision = room.revision;

                    const shapesToBroadcast: Shapes[] = incomingShapes.map((s) => ({
                        ...s,
                        version: (s.version ?? 0) + 1,
                        isDeleted: false,
                    }));

                    // 1. Single instant broadcast for the whole group
                    broadcastToOthers(room, socket, {
                        type: "shapes-updated",
                        payload: {
                            shapes: shapesToBroadcast,
                            roomRevision: nextRevision,
                        },
                    });

                    // 2. Single batched Prisma transaction for all moved/resized shapes
                    enqueueRoomDbWrite(room, async () => {
                        // Spread array loses tuple positioning in TS, so read results[0] explicitly
                        const results = await client.$transaction([
                            client.room.update({
                                where: { id: roomId },
                                data: { revision: { increment: 1 } },
                                select: { revision: true },
                            }),
                            ...shapesToBroadcast.map((shape) =>
                                client.sceneElement.updateMany({
                                    where: {
                                        roomId,
                                        elementId: shape.id,
                                        isDeleted: false,
                                    },
                                    data: {
                                        type: shape.type,
                                        data: shape as unknown as Prisma.InputJsonValue,
                                        ...(shape.orderKey ? { orderKey: shape.orderKey } : {}),
                                        version: { increment: 1 },
                                        revision: nextRevision,
                                        updatedBy: validUserId,
                                    },
                                })
                            ),
                        ]);

                        const updatedRoom = results[0] as { revision: number };

                        if (data.opId && socket.readyState === WebSocket.OPEN) {
                            socket.send(
                                JSON.stringify({
                                    type: "ack",
                                    payload: {
                                        opId: data.opId,
                                        roomRevision: updatedRoom.revision,
                                    },
                                })
                            );
                        }
                    });
                    return;
                }

                if (data.type === "reorder-shape") {
                    const { shapeId, orderKey, expectedVersion } = data.payload;
                    if (!room.lastOrderKey || orderKey > room.lastOrderKey) {
                        room.lastOrderKey = orderKey;
                    }

                    room.revision += 1;
                    const nextRevision = room.revision;
                    const nextVersion = (expectedVersion ?? 0) + 1;

                    // 1. Instant Z-order broadcast (never silently dropped)
                    broadcastToOthers(room, socket, {
                        type: "shape-reordered",
                        payload: {
                            shapeId,
                            orderKey,
                            version: nextVersion,
                            roomRevision: nextRevision,
                        },
                    });

                    // 2. Batched DB write (http-server overlays el.orderKey on load)
                    enqueueRoomDbWrite(room, async () => {
                        const [updatedRoom] = await client.$transaction([
                            client.room.update({
                                where: { id: roomId },
                                data: { revision: { increment: 1 } },
                                select: { revision: true },
                            }),
                            client.sceneElement.updateMany({
                                where: {
                                    roomId,
                                    elementId: shapeId,
                                    isDeleted: false,
                                },
                                data: {
                                    orderKey,
                                    version: { increment: 1 },
                                    revision: nextRevision,
                                    updatedBy: validUserId,
                                },
                            }),
                        ]);

                        if (data.opId && socket.readyState === WebSocket.OPEN) {
                            socket.send(
                                JSON.stringify({
                                    type: "ack",
                                    payload: {
                                        opId: data.opId,
                                        roomRevision: updatedRoom.revision,
                                        shapeId,
                                        version: nextVersion,
                                    },
                                })
                            );
                        }
                    });
                    return;
                }

                if (data.type === "delete-shape") {
                    const { shapeId } = data.payload;
                    room.revision += 1;
                    const nextRevision = room.revision;

                    // 1. Instant broadcast
                    broadcastToOthers(room, socket, {
                        type: "shape-deleted",
                        payload: {
                            shapeId,
                            roomRevision: nextRevision,
                        },
                    });

                    // 2. Batched soft-delete in DB
                    enqueueRoomDbWrite(room, async () => {
                        const [updatedRoom] = await client.$transaction([
                            client.room.update({
                                where: { id: roomId },
                                data: { revision: { increment: 1 } },
                                select: { revision: true },
                            }),
                            client.sceneElement.updateMany({
                                where: {
                                    roomId,
                                    elementId: shapeId,
                                    isDeleted: false,
                                },
                                data: {
                                    isDeleted: true,
                                    version: { increment: 1 },
                                    revision: nextRevision,
                                    updatedBy: validUserId,
                                },
                            }),
                        ]);

                        if (data.opId && socket.readyState === WebSocket.OPEN) {
                            socket.send(
                                JSON.stringify({
                                    type: "ack",
                                    payload: {
                                        opId: data.opId,
                                        roomRevision: updatedRoom.revision,
                                        shapeId,
                                    },
                                })
                            );
                        }
                    });
                    return;
                }

                if (data.type === "clear-canvas") {
                    room.revision += 1;
                    const nextRevision = room.revision;

                    broadcastToOthers(room, socket, {
                        type: "canvas-cleared",
                        payload: { roomRevision: nextRevision },
                    });

                    enqueueRoomDbWrite(room, async () => {
                        const [updatedRoom] = await client.$transaction([
                            client.room.update({
                                where: { id: roomId },
                                data: { revision: { increment: 1 } },
                                select: { revision: true },
                            }),
                            client.sceneElement.updateMany({
                                where: { roomId, isDeleted: false },
                                data: {
                                    isDeleted: true,
                                    revision: nextRevision,
                                    updatedBy: validUserId,
                                },
                            }),
                        ]);

                        if (data.opId && socket.readyState === WebSocket.OPEN) {
                            socket.send(
                                JSON.stringify({
                                    type: "ack",
                                    payload: {
                                        opId: data.opId,
                                        roomRevision: updatedRoom.revision,
                                    },
                                })
                            );
                        }
                    });
                    return;
                }

                if (data.type === "access-mode-update") {
                    broadcastToOthers(room, socket, {
                        type: "access-mode-update",
                        payload: { accessMode: data.payload.accessMode },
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
            void handleMessage(rawMessage);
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
            room.userMeta.set(socket, { userId, username });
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
            payload: { roomId, selfUserId: userId },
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

    broadcastRoomUsers(room);
    return true;
}

startWebSocketServer();