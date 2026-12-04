// The owner releases the timer when its work settles, including early rejection.
export function createDeadline(ms: number) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
  }, ms);
  timer.unref();
  return {signal: controller.signal, dispose: () => clearTimeout(timer)};
}
