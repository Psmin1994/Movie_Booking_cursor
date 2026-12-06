import { ValidateBy, type ValidationOptions } from "class-validator";
import { countCodePoints, utf8ByteLength } from "../user-input.js";

export function CodePointLength(
  min: number,
  max: number,
  validationOptions?: ValidationOptions,
): PropertyDecorator {
  return ValidateBy(
    {
      name: "codePointLength",
      constraints: [min, max],
      validator: {
        validate: (value: unknown) => {
          if (typeof value !== "string") return false;
          const length = countCodePoints(value);
          return length >= min && length <= max;
        },
        defaultMessage: (args) =>
          `${args?.property} must be between ${min} and ${max} characters`,
      },
    },
    validationOptions,
  );
}

export function MaxUtf8Bytes(
  max: number,
  validationOptions?: ValidationOptions,
): PropertyDecorator {
  return ValidateBy(
    {
      name: "maxUtf8Bytes",
      constraints: [max],
      validator: {
        validate: (value: unknown) =>
          typeof value === "string" && utf8ByteLength(value) <= max,
        defaultMessage: (args) =>
          `${args?.property} must be at most ${max} bytes when UTF-8 encoded`,
      },
    },
    validationOptions,
  );
}
