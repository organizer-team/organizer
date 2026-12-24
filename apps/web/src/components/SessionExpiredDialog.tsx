import { Modal } from './ui/dialog.tsx';
import { Button } from './ui/button.tsx';

/** ON-06: over the current screen, which stays as it is; only "Sign in again" closes it. */
export function SessionExpiredDialog({ open, onSignIn }: { open: boolean; onSignIn: () => void }) {
  return (
    <Modal
      open={open}
      dismissible={false}
      title="Session expired"
      description="Your session expired. Sign in again to continue."
    >
      <div className="flex justify-end">
        <Button onClick={onSignIn}>Sign in again</Button>
      </div>
    </Modal>
  );
}
