import type { ActivityRouteContext } from './types';

/** 川蜀纪行详情页（只读状态） */
export function mountTravelActivityRoutes({ mountGet }: ActivityRouteContext): void {
    mountGet('/api/activity-center/chuanshu', 'getTravelActivityStatus');
}
