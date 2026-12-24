import { useParams } from 'react-router-dom';
import { Empty } from 'antd';
import PlanCardPanel from './PlanCardPanel';

export default function PlanCardPage() {
  const { sessionId } = useParams<{ sessionId: string }>();
  if (!sessionId) return <Empty />;
  return <PlanCardPanel sessionId={sessionId} />;
}
