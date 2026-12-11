import { queryClient } from './query-client';
import { startScanShelf } from './scan-api';
import { scanQueue } from './scan-queue';

/**
 * Retries a photo in error: on the device when it never reached the server, else asks
 * `scan-shelf` to analyse it again (a photo in error is claimed again).
 */
export async function retryScanPhoto(photoId: string, where: 'local' | 'server'): Promise<void> {
  if (where === 'local') {
    scanQueue.retry(photoId);
    return;
  }
  try {
    await startScanShelf(photoId);
  } catch (error) {
    console.warn(`Could not restart the analysis of ${photoId}`, error);
  } finally {
    await queryClient.invalidateQueries({ queryKey: ['scan'] });
  }
}
