"""Protocol-specific failures raised when processing untrusted NFP input."""


class NFPError(Exception):
    """Base class for all NetForge Protocol errors."""


class AddressValidationError(NFPError, ValueError):
    """A virtual MAC address is malformed or violates NFP policy."""


class FrameValidationError(NFPError, ValueError):
    """A frame field violates a semantic NFP invariant."""


class FrameFormatError(FrameValidationError):
    """Untrusted wire bytes cannot be parsed as one complete NFP frame."""


class CRCMismatchError(FrameValidationError):
    """The transmitted CRC32 does not match the protected bytes."""


class ACKValidationError(NFPError, ValueError):
    """An ACK payload or ACK frame cannot confirm the supplied context."""


class ControlValidationError(NFPError, ValueError):
    """A text WebSocket control message is malformed or unsupported."""


class EnvelopeError(NFPError, ValueError):
    """A server-to-Agent forwarding envelope is malformed or unsupported."""
