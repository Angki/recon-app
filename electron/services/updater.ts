import { logger } from './logger';
import { toolManager } from './toolManager';

export class UpdaterService {
  async updateTools(sender: Electron.WebContents) {
    const sendOutput = (msg: string) => {
      logger.info(msg, 'Updater');
      if (!sender.isDestroyed()) {
        sender.send('update:output', msg);
      }
    };

    sendOutput('[*] Starting unified tool suite update process...');

    try {
      const bridgeSender = {
        isDestroyed: () => sender.isDestroyed(),
        send: (channel: string, payload: unknown) => {
          if (sender.isDestroyed()) return;
          if (channel === 'tools:update-progress' && payload && typeof payload === 'object' && 'message' in payload) {
            sendOutput(String((payload as { message: unknown }).message));
          } else if (channel === 'tools:update-status') {
            sender.send('update:status', payload);
          } else {
            sender.send(channel, payload);
          }
        }
      } as unknown as Electron.WebContents;

      await toolManager.updateAll(bridgeSender);
      sendOutput('[*] Tools update completed.');
      if (!sender.isDestroyed()) {
        sender.send('update:status', 'DONE');
      }
    } catch (err: unknown) {
      sendOutput(`[-] Critical error during update: ${(err as Error).message}`);
      if (!sender.isDestroyed()) {
        sender.send('update:status', 'ERROR');
      }
    }
  }
}

export const updaterService = new UpdaterService();
