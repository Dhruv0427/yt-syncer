export interface RuntimeMessagingPort {
  readonly id?: string;
  readonly lastError?: { message?: string };
  sendMessage(message: unknown, callback: (response: unknown) => void): void;
}

export interface ContentControllerMarker {
  extensionId: string;
  isActive(): boolean;
  hasRuntimeContext(): boolean;
  dispose(): void;
}

export function isExtensionContextInvalidated(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /extension context invalidated|context invalidated/i.test(message);
}

export function canReuseContentController(
  controller: unknown,
  extensionId: string,
): controller is ContentControllerMarker {
  if (typeof controller !== "object" || controller === null) return false;
  const candidate = controller as Partial<ContentControllerMarker>;
  if (candidate.extensionId !== extensionId
    || typeof candidate.isActive !== "function"
    || typeof candidate.hasRuntimeContext !== "function"
    || typeof candidate.dispose !== "function") return false;
  try {
    return candidate.isActive() && candidate.hasRuntimeContext();
  } catch {
    return false;
  }
}

export function createContentLifecycle(onCleanupError: (error: unknown) => void) {
  let active = true;
  const cleanups = new Set<() => void>();

  return {
    isActive: () => active,
    addCleanup(cleanup: () => void): () => void {
      if (!active) {
        cleanup();
        return () => undefined;
      }
      cleanups.add(cleanup);
      return () => cleanups.delete(cleanup);
    },
    dispose(): void {
      if (!active) return;
      active = false;
      for (const cleanup of cleanups) {
        try {
          cleanup();
        } catch (error) {
          onCleanupError(error);
        }
      }
      cleanups.clear();
    },
  };
}

export function createSafeRuntimeMessenger(
  runtime: RuntimeMessagingPort,
  onUnavailable: () => void,
  onError: (error: unknown) => void,
) {
  let unavailable = false;

  function markUnavailable(): void {
    if (unavailable) return;
    unavailable = true;
    onUnavailable();
  }

  function handleError(error: unknown): void {
    if (isExtensionContextInvalidated(error)) {
      markUnavailable();
      return;
    }
    onError(error);
  }

  function isAvailable(): boolean {
    if (unavailable) return false;
    try {
      if (typeof runtime.id === "string" && runtime.id.length > 0) return true;
      markUnavailable();
      return false;
    } catch (error) {
      handleError(error);
      if (!unavailable) markUnavailable();
      return false;
    }
  }

  return {
    isAvailable,
    handleError,
    sendMessage(message: unknown, callback: (response: unknown) => void = () => undefined): boolean {
      if (!isAvailable()) return false;
      try {
        runtime.sendMessage(message, (response) => {
          try {
            if (!isAvailable()) return;
            const lastError = runtime.lastError;
            if (lastError) {
              handleError(new Error(lastError.message ?? "Chrome runtime messaging failed."));
              return;
            }
            callback(response);
          } catch (error) {
            handleError(error);
          }
        });
        return true;
      } catch (error) {
        handleError(error);
        return false;
      }
    },
  };
}
