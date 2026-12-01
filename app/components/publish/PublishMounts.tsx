import { useStore } from '@nanostores/react';
import { MySitesPage } from './MySitesPage';
import { PublishDialog } from './PublishDialog';
import { chatId, description } from '~/lib/persistence/useChatHistory';
import { getLink } from '~/lib/projects/links';
import { mySitesPageOpen, publishDialogOpen } from '~/lib/stores/layout';
import { authDialog, authState, buyCreditsDialog } from '~/lib/supabase/auth';
import { webcontainer } from '~/lib/webcontainer';

/**
 * The Publish dialog and the "My sites" page, mounted once (with the account
 * menu, on every page). The Deploy menu and the account menus open them.
 */
export function PublishMounts() {
  const publishOpen = useStore(publishDialogOpen);
  const sitesOpen = useStore(mySitesPageOpen);
  const currentChatId = useStore(chatId);
  const title = useStore(description);
  const auth = useStore(authState);

  /*
   * Every id this project has: its online id (once saved online; sent to the
   * server so another device finds the site) and its browser chat id (the id a
   * site published before the first online save was remembered under).
   */
  const cloudId = currentChatId ? getLink(currentChatId)?.cloudId : undefined;

  const projectIds = [cloudId, currentChatId].filter(
    (id, index, all): id is string => Boolean(id) && all.indexOf(id) === index,
  );

  const projectId = projectIds[0];

  const signIn = () => {
    publishDialogOpen.set(false);
    mySitesPageOpen.set(false);
    authDialog.set({ hint: 'Sign in to publish your site.' });
  };

  const buy = () => {
    publishDialogOpen.set(false);
    mySitesPageOpen.set(false);
    buyCreditsDialog.set(true);
  };

  return (
    <>
      <PublishDialog
        open={publishOpen}
        onClose={() => publishDialogOpen.set(false)}
        projectId={projectId}
        projectIds={projectIds}
        defaultTitle={title}
        plan={auth.plan}
        getRuntime={() => webcontainer}
        onSignIn={signIn}
        onBuy={buy}
      />
      <MySitesPage open={sitesOpen} onClose={() => mySitesPageOpen.set(false)} onSignIn={signIn} onBuy={buy} />
    </>
  );
}
