"""Receiver-specific protocol exceptions for Agent Engine observability."""


class ReceivedFrameRejectedError(ValueError):
    """A binary frame passed wire decoding but is not addressed to this Agent session."""
