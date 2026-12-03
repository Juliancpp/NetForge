export class NfpError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export class AddressValidationError extends NfpError {}
export class FrameValidationError extends NfpError {}
export class FrameFormatError extends FrameValidationError {}
export class CrcMismatchError extends FrameValidationError {}
export class AckValidationError extends NfpError {}
export class EnvelopeError extends NfpError {}
export class ControlValidationError extends NfpError {}
export class FilePayloadError extends NfpError {}
export class RandomSourceError extends NfpError {}
