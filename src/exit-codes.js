export const EXIT_COMPLETED = 0;
export const EXIT_BLOCKING = 1;
export const EXIT_TOOL_ERROR = 2;

export class ToolError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ToolError';
    this.exitCode = EXIT_TOOL_ERROR;
  }
}
