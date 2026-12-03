/**
 * Let queued stdout and stderr writes reach the supervising process before
 * explicitly exiting. The supervisor owns both pipes, caps their bytes, and
 * enforces a deadline even if a write never completes.
 */
export async function flushWorkerLogs(): Promise<void> {
  await Promise.all([process.stdout, process.stderr].map(stream =>
    new Promise<void>((resolve, reject) => {
      stream.write('', error => error ? reject(error) : resolve());
    })));
}
