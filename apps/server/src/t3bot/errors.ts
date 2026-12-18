import * as Schema from "effect/Schema";

export class T3BotValidationError extends Schema.TaggedError<T3BotValidationError>()(
  "T3BotValidationError",
  {
    message: Schema.String,
  },
) {}

export class T3BotNotFoundError extends Schema.TaggedError<T3BotNotFoundError>()(
  "T3BotNotFoundError",
  { resource: Schema.String },
) {
  override get message() {
    return `No matching ${this.resource}.`;
  }
}

const isDomainError = Schema.is(Schema.Union([T3BotValidationError, T3BotNotFoundError]));
export function message(cause: unknown) {
  if (isDomainError(cause)) return cause.message;
  return "T3-Bot could not complete the operation.";
}
