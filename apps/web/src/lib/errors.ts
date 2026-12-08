/**
 * The message to show a person when something fails. Errors from client-core (`ApiClientError`,
 * `ChatError`) already carry a message written for the person; anything else gets a plain fallback
 * rather than a developer's text.
 */
import { ChatError, isApiError } from '@dogpark/client-core';

export function messageOf(error: unknown, fallback = 'Something went wrong. Please try again.'): string {
  if (isApiError(error) || error instanceof ChatError) return error.message || fallback;
  return fallback;
}
