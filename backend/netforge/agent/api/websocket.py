import asyncio

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

router = APIRouter()


@router.websocket("/ws/v1/events")
async def event_stream(websocket: WebSocket) -> None:
    await websocket.accept()
    bus = websocket.app.state.agent_engine.events
    queue = bus.subscribe()

    async def send_events():
        while True:
            event = await queue.get()
            await websocket.send_json(event.public())

    async def watch_disconnect():
        while (await websocket.receive())["type"] != "websocket.disconnect":
            pass

    tasks = [asyncio.create_task(send_events()), asyncio.create_task(watch_disconnect())]
    try:
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            task.result()
    except (WebSocketDisconnect, asyncio.CancelledError):
        pass
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        bus.unsubscribe(queue)
