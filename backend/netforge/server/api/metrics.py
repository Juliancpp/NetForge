from fastapi import APIRouter, Request

router = APIRouter(prefix="/api/v1", tags=["metrics"])


@router.get("/metrics")
async def metrics(request: Request) -> dict[str, object]:
    state = request.app.state.netforge
    return {
        "metrics": state.dispatcher.metrics.public(),
        "scheduler": {
            "pending": state.scheduler._queue.qsize(),
            "active": len(state.scheduler._active),
            "capacity": state.scheduler.capacity,
            "overflow": state.scheduler.dropped,
        },
        "conditions": [condition.public() for condition in state.conditions.conditions.values()],
        "faults": [rule.public() for rule in state.faults.rules],
        "measurement_unit": "logical frames/copies; monotonic scheduler",
        "persistence": state.persistence.public(),
    }
