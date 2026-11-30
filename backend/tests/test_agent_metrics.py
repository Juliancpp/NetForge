from netforge.agent.metrics import AgentMetrics


def test_metrics_start_zero_and_timing_null() -> None:
    metrics = AgentMetrics(sample_limit=2)
    data = metrics.public()
    assert data["original_transmissions"] == 0
    assert data["total_attempts"] == 0
    assert data["last_rtt_ms"] is None
    assert data["average_delivery_duration_ms"] is None


def test_metrics_samples_are_bounded_and_aggregated() -> None:
    metrics = AgentMetrics(sample_limit=2)
    metrics.rtt_samples.extend([10.0, 20.0, 30.0])
    metrics.delivery_samples.extend([40.0, 60.0, 80.0])
    metrics.inc("original_transmissions")
    metrics.inc("total_attempts", 2)
    metrics.inc("payload_bytes_transmitted", 9)
    data = metrics.public()
    assert data["rtt_sample_count"] == 2
    assert data["minimum_rtt_ms"] == 20.0
    assert data["maximum_rtt_ms"] == 30.0
    assert data["average_rtt_ms"] == 25.0
    assert data["last_delivery_duration_ms"] == 80.0
    assert data["payload_bytes_transmitted"] == 9
