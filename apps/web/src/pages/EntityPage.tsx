import { useParams } from 'react-router';
import { useSpaces } from '../api/hooks.ts';
import { EntityView } from '../components/entity/EntityView.tsx';
import { Page } from '../components/Page.tsx';

/** Full-page unified entity view at `/s/:spaceId/e/:entityId`. */
export function EntityPage() {
  const { spaceId = '', entityId = '' } = useParams();
  const spaces = useSpaces();
  const role = spaces.data?.find((s) => s.id === spaceId)?.role;
  const readOnly = role === 'viewer';

  return (
    <Page width="wide">
      <EntityView entityId={entityId} spaceId={spaceId} mode="page" readOnly={readOnly} />
    </Page>
  );
}
