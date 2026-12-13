import { Redirect } from 'expo-router';

import { StateMessage } from '@/components/state-message';
import { useWishlistId } from '@/hooks/use-reading-lists';
import { errorMessage } from '@/lib/error-message';
import { strings } from '@/strings';

/** The library's wishlist: created on first visit, then shown as a list. */
export default function WishlistScreen() {
  const wishlist = useWishlistId();
  if (wishlist.isPending) return <StateMessage message={strings.common.loading} loading />;
  if (wishlist.isError) {
    return (
      <StateMessage
        tone="error"
        message={strings.wishlist.loadError}
        hint={errorMessage(wishlist.error)}
        onRetry={() => void wishlist.refetch()}
      />
    );
  }
  return <Redirect href={{ pathname: '/lists/[listId]', params: { listId: wishlist.data } }} />;
}
