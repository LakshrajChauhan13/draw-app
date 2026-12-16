import { WebSocket, WebSocketServer } from "ws";
import jwt, { JsonWebTokenError, JwtPayload } from "jsonwebtoken";
import { JWT_SECRET_KEY } from "@repo/backend-common/config";
import { client } from '@repo/db/client'

function authenticateUser(token: string): string | null {
    try{
        const decodedInfo = jwt.verify(token as string, JWT_SECRET_KEY); 
        console.log(decodedInfo);
        
        if(!decodedInfo || !(decodedInfo as JwtPayload).userId){
            return null;
        }
        return (decodedInfo as JwtPayload).userId;
    }catch(err){
        console.log(err);
        return null;
    }
}

interface RoomData {
    users: Set <WebSocket>;          // using set instead of an [], coz SET always carries the unique values. as all websocket/user are unique.
    userId: Set <string>;
    clock: NodeJS.Timeout | undefined
}
const rooms = new Map<string, RoomData>();

async function startWebSocketServer(){
    let connected = false;
    let retries = 5;

    while(!connected && retries > 0){
        try{
            await client.$connect();
            connected = true;
            console.log('🔌Database link secured successfully! Neon is up.');
        }catch(error){
            retries--;
            console.error(`⏳ Neon DB is cold-booting. Retries remaining: ${retries}. Re-trying handshake...`);
            await new Promise((resolve) => setTimeout(resolve, 2500))
        }
    }

    if(!connected){
        console.error("❌ Critical Failure: WebSocket cluster could not bridge to Neon DB.");
        process.exit(1);
    }
     
    console.log("🚀WebSocket engine running smoothly on port 8080");

    const wss = new WebSocketServer({port: 8080})

    wss.on('connection', async (socket: WebSocket, request) => {
    const url = request.url;
    const queryParams = new URLSearchParams(url?.split('?')[1]);
    const rawToken = queryParams.get('token');

    const token = rawToken && rawToken !== "null" && rawToken !== "undefined" ? rawToken : null;
    const validUserId = token ? authenticateUser(token) : null;
    const userId = validUserId || `guest_${Math.random().toString(36).substring(2, 9)}`
    const isGuest = !validUserId ;
    
    // if(!userId){
    //     guestId = `guest_${Math.random().toString(36).substring(2, 9)}`
    //     // socket.close();
    //     // return;
    // }

    let cachedUsername: string | undefined;
    let currentRoomId: string | undefined ; 
    let roomAdminId: string;
    
    socket.on('message', async (message) => {
        
        try{
            const data = JSON.parse(message.toString());

            if(data.type === 'join'){
                const roomId = data.payload.roomId ;
                const roomIdExistsInDB = await client.room.findUnique({
                    where: {
                        id: roomId
                    }
                })
                if(!roomIdExistsInDB){
                    socket.send(JSON.stringify({
                        type: "error",
                        message: "Room not found!"
                    }))
                    return
                }          

                roomAdminId = roomIdExistsInDB.adminId;
                
                if(!rooms.has(roomId)){
                    rooms.set(roomId, { users: new Set(), userId: new Set(), clock: undefined})
                }

                if(!cachedUsername){
                    if(!isGuest){
                        const userData = await client.user.findFirst({
                            where: {
                                id: userId
                            },
                            select: {
                                username: true,
                                id: true
                            }
                        })
                        cachedUsername = userData?.username || 'Authenticated User'
                    }else{
                    cachedUsername = `Guest (${userId.slice(-4)})`;   
                    }
                }

                await handleJoin(socket, roomId, userId, cachedUsername);
                currentRoomId = roomId;
            }

            if(data.type === 'draw'){
                if(currentRoomId && rooms.has(currentRoomId)){
                    const drawing = data.payload.shape;
                    const room = rooms.get(currentRoomId);
                    console.log(drawing);

                    room?.users.forEach((clientSocket) => {
                        if(clientSocket !== socket && clientSocket.readyState === WebSocket.OPEN){
                            clientSocket.send(JSON.stringify({
                                type: "received",
                                payload: {
                                    drawing: drawing
                                }
                            }))
                        }
                    })
                    
                    const res = await client.chat.create({
                        data: {
                            shapeId: drawing.id,
                            message: JSON.stringify(drawing),
                            roomId: currentRoomId,
                        }
                    })
                }
            }

            if (data.type === "update-shape") {
                if (currentRoomId && rooms.has(currentRoomId)) {
                    const updatedShape = data.payload.shape;
                    const room = rooms.get(currentRoomId);

                    room?.users.forEach((clientSocket) => {
                        if (clientSocket !== socket && clientSocket.readyState === WebSocket.OPEN) {
                            clientSocket.send(JSON.stringify({
                                type: "shape-updated",
                                payload: { shape: updatedShape }
                            }));
                        }
                    });

                    if (updatedShape?.id) {
                        await client.chat.updateMany({
                            where: {
                                shapeId: updatedShape.id,
                                roomId: currentRoomId,
                            },
                            data: {
                                message: JSON.stringify(updatedShape),
                            }
                        });
                    }
                }
            }

            if (data.type === "shape-moving") {
                if (currentRoomId && rooms.has(currentRoomId)) {
                    const movingShape = data.payload.shape;
                    const room = rooms.get(currentRoomId);

                    // Broadcast directly as "shape-updated" — NO database write here
                    room?.users.forEach((clientSocket) => {
                        if (clientSocket !== socket && clientSocket.readyState === WebSocket.OPEN) {
                            clientSocket.send(JSON.stringify({
                                type: "shape-updated",
                                payload: { shape: movingShape },
                            }));
                        }
                    });
                }
            }

            if (data.type === "delete-shape") {
                if (currentRoomId && rooms.has(currentRoomId)) {
                    const shapeId = data.payload.shapeId;
                    const room = rooms.get(currentRoomId);

                    // 1. Broadcast deletion immediately
                    room?.users.forEach((clientSocket) => {
                        if (clientSocket !== socket && clientSocket.readyState === WebSocket.OPEN) {
                            clientSocket.send(
                                JSON.stringify({
                                    type: "shape-deleted",
                                    payload: { shapeId },
                                })
                            );
                        }
                    });

                    // 2. Remove from Neon DB
                    if (shapeId) {
                        await client.chat.deleteMany({
                            where: {
                                shapeId,
                                roomId: currentRoomId,
                            },
                        });
                    }
                }
            }

            if(data.type === 'draw-preview'){
                if(currentRoomId && rooms.has(currentRoomId)) {
                    const previewShape = data.payload.previewShape;
                    const room = rooms.get(currentRoomId);

                    room?.users.forEach((clientSocket) => {
                        if (clientSocket !== socket && clientSocket.readyState === WebSocket.OPEN) {
                            clientSocket.send(JSON.stringify({
                                type: "live-preview-update",
                                payload: { previewShape: previewShape }
                            }));
                        }
                    });
                }
            }

            if(data.type === 'clear-preview'){
                if(currentRoomId && rooms.has(currentRoomId)) {
                    const room = rooms.get(currentRoomId);

                    room?.users.forEach((clientSocket) => {
                        if(clientSocket !== socket && clientSocket.readyState === WebSocket.OPEN) {
                            clientSocket.send(JSON.stringify({
                                type: "clear-live-preview"
                            }));
                        }
                    });
                }
            }

            if(data.type === 'access-mode-update'){
                if(currentRoomId && rooms.has(currentRoomId)){
                    const newMode = data.payload.accessMode;
                    const room = rooms.get(currentRoomId);
                    console.log(newMode)
                    room?.users.forEach((clienSocket) => {
                        if(clienSocket !== socket && clienSocket.readyState === WebSocket.OPEN){
                            clienSocket.send(JSON.stringify({
                                type: "access-mode-update",
                                payload: {
                                    accessMode: newMode
                                }
                            }))
                        }
                    })
                }
            }

            if(data.type === "cursor-move"){
                if(currentRoomId && rooms.has(currentRoomId)){
                    const room = rooms.get(currentRoomId);
                    room?.users.forEach((clientSocket) => {
                        if(clientSocket !== socket && clientSocket.readyState === WebSocket.OPEN ){
                            clientSocket.send(
                                JSON.stringify({
                                    type: "cursor-update",
                                    payload: {
                                        userId,
                                        username: cachedUsername || "Guest"
                                    } 
                                })
                            )
                        }
                    })
                }
            }
            
        }
        catch(err){
            console.error('error occurred --------->', err );
            if(socket.readyState === WebSocket.OPEN){
                socket.send(
                    JSON.stringify({
                        type: "error",
                        message: "Server is waking up, try again in a moment"
                    })
                )
            }
        }
    })

    socket.on('close', async (message) => {
        if(currentRoomId && rooms.has(currentRoomId)) {
            const room = rooms.get(currentRoomId)!;
            room.users.delete(socket);
            room.userId.delete(userId);
            console.log(`${userId} left the room`)
            room.users.forEach(clientSocket => {
                if( clientSocket.readyState === WebSocket.OPEN && clientSocket !== socket){
                    clientSocket.send(JSON.stringify({
                        type: "system",
                        message: `${cachedUsername} has left the room`
                    }))
                    clientSocket.send(JSON.stringify({
                        type: "cursor-leave",
                        payload: { userId }
                    }))
                }
            })
            
            if(room.users.size === 0){
                rooms.delete(currentRoomId);
                console.log(`🧹 Vacant Room ${currentRoomId} unmounted cleanly from in memory tracking.`);
            }
        }       
    })
})
}

async function handleJoin(socket: WebSocket, roomId: string, userId: string, username: string) {
    const room = rooms.get(roomId);
    if (!room) return;
    // console.log(username, "from handleJoin")

    const isAlreadyInRoom = room.users.has(socket);

    if (!isAlreadyInRoom) {
    if (room.users.size < 10) {
        room.users.add(socket);
        room.userId.add(userId);
    } else {
        socket.send(JSON.stringify({
            type: 'error',
            payload: { roomId },
            message: 'Room is full (Max 10 allowed)'
        }));
        return;
    }
    }

    socket.send(JSON.stringify({
        type: "joined",
        payload: { roomId },
        roomUserCount: room.users.size
    }));

    if (!isAlreadyInRoom) {
        
    const systemObj = {
        type: 'system',
        message: `${username} has joined!`,
        userId: userId,
        id: Math.random().toString(36).substring(2, 9),
        roomUserCount: room.users.size
    };

    room.users.forEach((client) => {
        if (client.readyState === WebSocket.OPEN && client !== socket) {
            client.send(JSON.stringify(systemObj));
        }
    });
    }

    if (room.clock) {
    clearTimeout(room.clock);
    room.clock = undefined;
    }
    // Notice: Historical database fetch is gone from here!
}
 
startWebSocketServer()