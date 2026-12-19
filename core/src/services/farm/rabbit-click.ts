/**
 * 自家农场点击好友放下的小兔子（6011）领取种植经验。
 * 协议与清理青蛙相同，走 PlantService.Farming，但不传 land_ids。
 */

export {};

const { isAutomationOn } = require('../../models/store');
const { getUserState } = require('../../utils/network');
const { toNum, log, logWarn } = require('../../utils/utils');
const { farming } = require('./api');
const { runExclusiveAutomationTask } = require('../automation-lock');

const RABBIT_ITEM_ID = 6011;

let clickInFlight: Promise<any> | null = null;

function hasOwnFarmRabbit(eventsOrReply: any): boolean {
    const events: any[] = Array.isArray(eventsOrReply)
        ? eventsOrReply
        : (Array.isArray(eventsOrReply?.social_events) ? eventsOrReply.social_events : []);
    return events.some((event: any) => toNum(event?.item_id) === RABBIT_ITEM_ID);
}

function formatRabbitRewards(reply: any): string {
    const rewards = Array.isArray(reply?.social_event_rewards) ? reply.social_event_rewards : [];
    const parts: string[] = [];
    for (const entry of rewards) {
        if (toNum(entry?.item_id) !== RABBIT_ITEM_ID && toNum(entry?.item_id) !== 0) continue;
        const reward = entry?.reward || {};
        const itemId = toNum(reward.id ?? reward.item_id);
        const count = toNum(reward.count);
        if (itemId === 1101 && count > 0) parts.push(`+${count} 种植经验`);
        else if (itemId > 0 && count > 0) parts.push(`物品 ${itemId} x${count}`);
    }
    return parts.join('，') || '+30 种植经验';
}

async function clickOwnFarmRabbit(eventsOrReply: any, source: string = 'all_lands'): Promise<any> {
    if (!isAutomationOn('farm_rabbit_click')) {
        return { clicked: false, skipped: true, reason: 'disabled' };
    }
    if (!hasOwnFarmRabbit(eventsOrReply)) {
        return { clicked: false, skipped: true, reason: 'absent' };
    }
    if (!getUserState()?.gid) {
        return { clicked: false, skipped: true, reason: 'offline' };
    }
    if (clickInFlight) return clickInFlight;

    clickInFlight = (async () => {
        try {
            const reply = await farming([], [RABBIT_ITEM_ID]);
            const rewardText = formatRabbitRewards(reply);
            log('农场', `已点击自家小兔子，获得 ${rewardText}`, {
                module: 'farm',
                event: '点击小兔子',
                result: 'ok',
                source,
                rewards: reply?.social_event_rewards || [],
            });
            return { clicked: true, skipped: false, reason: '', reply, message: rewardText };
        } catch (error: any) {
            const message = String(error?.errorMessage || error?.message || '点击失败');
            logWarn('农场', `点击自家小兔子未成功，已跳过: ${message}`, {
                module: 'farm',
                event: '点击小兔子',
                result: 'skip',
                source,
            });
            return { clicked: false, skipped: true, reason: 'error', message };
        } finally {
            clickInFlight = null;
        }
    })();
    return clickInFlight;
}

function scheduleOwnFarmRabbitClick(eventsOrReply: any, source: string = 'notify'): void {
    if (!hasOwnFarmRabbit(eventsOrReply)) return;
    void runExclusiveAutomationTask('farm_rabbit_click', () => clickOwnFarmRabbit(eventsOrReply, source), { detached: true })
        .catch(() => {});
}

module.exports = {
    RABBIT_ITEM_ID,
    hasOwnFarmRabbit,
    formatRabbitRewards,
    clickOwnFarmRabbit,
    scheduleOwnFarmRabbitClick,
};
