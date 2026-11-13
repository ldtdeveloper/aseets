import { Tag } from 'antd';
import { PRIORITY, STATUS, WO_STATUS } from '../api';

export const StatusTag = ({ status }: { status: string }) =>
  <Tag color={STATUS[status]?.color}>{STATUS[status]?.label ?? status}</Tag>;

export const WoStatusTag = ({ status }: { status: string }) =>
  <Tag color={WO_STATUS[status]?.color}>{WO_STATUS[status]?.label ?? status}</Tag>;

export const PriorityTag = ({ priority }: { priority: string }) =>
  <Tag color={PRIORITY[priority]?.color}>{PRIORITY[priority]?.label ?? priority}</Tag>;

/** "Plan state" of a maintenance plan, as the API computes it. */
export const DueTag = ({ state }: { state: string }) => (
  <Tag color={{ overdue: 'red', due: 'orange', scheduled: 'green', inactive: 'default' }[state]}>
    {{ overdue: 'Overdue', due: 'Due', scheduled: 'Scheduled', inactive: 'Inactive' }[state] ?? state}
  </Tag>
);
