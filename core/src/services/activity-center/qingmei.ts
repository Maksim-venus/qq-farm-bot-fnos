export {};

function createQingMeiActivityService(deps: any) {
    const {
        types,
        sendMsgAsync,
        GatewayError,
        getBag,
        getBagItems,
        getMutantEffectsByIds,
        getActivityWindows,
        getSystemDateKey,
        reportActivityShare,
        int64String,
        int64Number,
        bytesToText,
        itemDto,
        textContent,
        businessError,
        positiveDecimal,
        activityWindowIsActive,
        serializeMutation,
        getActivityCenterSnapshot,
    } = deps;

    const QINGMEI_DAILY_ACTIVITY_ID = '2026081201';
    const QINGMEI_BREW_ACTIVITY_ID = '2026081202';
    const QIONGNIANG_DAILY_ACTIVITY_ID = '2026121701';
    const QIONGNIANG_BREW_ACTIVITY_ID = '2026121702';
    const QIONGNIANG_GROUP_ID = '2026121700';
    const QINGMEI_ITEM_ID = 41221;
    const QIONGNIANG_ITEM_ID = 40017;
    const QINGMEI_DAILY_GRANT_ID = 3;
    const QIONGNIANG_DAILY_GRANT_ID = 5;
    const QUERY_QINGMEI_OPERATE_TYPE = 7;
    const CLAIM_QINGMEI_SEED_OPERATE_TYPE = 4;
    const START_QINGMEI_BREW_OPERATE_TYPE = 14;
    const CONTINUE_QINGMEI_BREW_OPERATE_TYPE = 15;
    const SELL_QINGMEI_BREW_OPERATE_TYPE = 16;
    const QINGMEI_SHARE_SOURCE = 11;
    const QINGMEI_SHARE_SCENE = 215;
    const QIONGNIANG_SHARE_SOURCE = 32;
    const QIONGNIANG_SHARE_SCENE = 216;
    const QINGMEI_SHARED_SETTLEMENT_MODE = 2;
    const QINGMEI_NORMAL_SETTLEMENT_MODE = 1;
    const QINGMEI_DAILY_ALREADY_CLAIMED_CODE = 1034014;
    const QINGMEI_ACTIVITY_UID = 'QingMeiActivity';
    let qingMeiSeedClaimedDateKey = '';
    let resolvedDailyActivityId = QINGMEI_DAILY_ACTIVITY_ID;
    let resolvedBrewActivityId = QINGMEI_BREW_ACTIVITY_ID;
    let resolvedItemId = QINGMEI_ITEM_ID;
    let resolvedGrantId = QINGMEI_DAILY_GRANT_ID;
    let resolvedShareSource = QINGMEI_SHARE_SOURCE;
    let resolvedShareScene = QINGMEI_SHARE_SCENE;
    let resolvedActivityName = '青酿换万金';

    async function operateQingMei(requestType: any, payload: any, expectedErrorCodes: number[] = []): Promise<any> {
        const body = Buffer.from(requestType.encode(requestType.create(payload)).finish());
        const { body: replyBody } = await sendMsgAsync(
            'gamepb.activitypb.ActivityService',
            'Operate',
            body,
            { expectedErrorCodes },
        );
        return types.ActivityOperateReply.decode(replyBody);
    }

    function extraUid(activity: any): string {
        const text = bytesToText(activity?.extra).trim();
        if (!text) return '';
        try {
            const parsed = JSON.parse(text);
            if (parsed && typeof parsed === 'object' && parsed.uid) return String(parsed.uid);
        } catch {}
        return text.includes(QINGMEI_ACTIVITY_UID) ? QINGMEI_ACTIVITY_UID : '';
    }

    function flattenActivities(reply: any): any[] {
        const rows: any[] = [];
        for (const entry of Array.isArray(reply?.activities) ? reply.activities : []) {
            rows.push(entry);
            for (const child of Array.isArray(entry?.children) ? entry.children : []) rows.push(child);
        }
        return rows;
    }

    function applyResolvedActivity(brewContent: any, dailyContent: any, brewData: any) {
        resolvedBrewActivityId = int64String(brewContent?.activity_id) || QINGMEI_BREW_ACTIVITY_ID;
        resolvedDailyActivityId = int64String(dailyContent?.activity_id) || (
            resolvedBrewActivityId === QIONGNIANG_BREW_ACTIVITY_ID ? QIONGNIANG_DAILY_ACTIVITY_ID : QINGMEI_DAILY_ACTIVITY_ID
        );
        const ingredientIds = (Array.isArray(brewData?.ingredient_item_ids) ? brewData.ingredient_item_ids : []).map(int64Number).filter((id: number) => id > 0);
        resolvedItemId = ingredientIds[0] || (resolvedBrewActivityId === QIONGNIANG_BREW_ACTIVITY_ID ? QIONGNIANG_ITEM_ID : QINGMEI_ITEM_ID);
        resolvedGrantId = resolvedBrewActivityId === QIONGNIANG_BREW_ACTIVITY_ID ? QIONGNIANG_DAILY_GRANT_ID : QINGMEI_DAILY_GRANT_ID;
        const isQiongniang = resolvedBrewActivityId === QIONGNIANG_BREW_ACTIVITY_ID || resolvedBrewActivityId.startsWith('20261217');
        resolvedShareSource = isQiongniang ? QIONGNIANG_SHARE_SOURCE : QINGMEI_SHARE_SOURCE;
        resolvedShareScene = isQiongniang ? QIONGNIANG_SHARE_SCENE : QINGMEI_SHARE_SCENE;
        resolvedActivityName = bytesToText(brewContent?.name) || (isQiongniang ? '琼酿换万金' : '青酿换万金');
    }

    async function resolveQingMeiActivities(): Promise<boolean> {
        try {
            const body = Buffer.from(types.ActivityListRequest.encode(types.ActivityListRequest.create({ game_scene_id: 1 })).finish());
            const { body: replyBody } = await sendMsgAsync('gamepb.activitypb.ActivityService', 'List', body);
            const reply = types.ActivityListReply.decode(replyBody);
            const rows = flattenActivities(reply);
            const brewEntry = rows.find((entry: any) => {
                const content = entry?.activity || {};
                const id = int64String(content.activity_id);
                return (int64Number(content.type) === 12 && extraUid(content) === QINGMEI_ACTIVITY_UID)
                    || id === QINGMEI_BREW_ACTIVITY_ID
                    || id === QIONGNIANG_BREW_ACTIVITY_ID;
            });
            if (brewEntry?.activity && activityWindowIsActive(brewEntry.activity)) {
                const groupId = int64String(brewEntry.activity.group_id);
                const dailyEntry = rows.find((entry: any) => {
                    const content = entry?.activity || {};
                    const id = int64String(content.activity_id);
                    return id === QINGMEI_DAILY_ACTIVITY_ID
                        || id === QIONGNIANG_DAILY_ACTIVITY_ID
                        || (int64Number(content.type) === 4 && (!groupId || int64String(content.group_id) === groupId));
                });
                applyResolvedActivity(brewEntry.activity, dailyEntry?.activity, brewEntry.qingmei_brew);
                const liveGrantId = int64Number(dailyEntry?.qingmei_daily_seed?.grant?.grant_id);
                if (liveGrantId > 0) resolvedGrantId = liveGrantId;
                return true;
            }
        } catch {}

        const activityWindows = await getActivityWindows();
        const qingMeiWindow = activityWindows.find((activity: any) => (
            [QINGMEI_DAILY_ACTIVITY_ID, QINGMEI_BREW_ACTIVITY_ID, '2026081200', QIONGNIANG_DAILY_ACTIVITY_ID, QIONGNIANG_BREW_ACTIVITY_ID, QIONGNIANG_GROUP_ID].includes(String(activity?.id || ''))
            && activityWindowIsActive(activity)
        ));
        if (!qingMeiWindow) return false;
        const windowId = String(qingMeiWindow.id || '');
        if (windowId.startsWith('20261217')) {
            applyResolvedActivity({ activity_id: QIONGNIANG_BREW_ACTIVITY_ID, name: qingMeiWindow.name }, { activity_id: QIONGNIANG_DAILY_ACTIVITY_ID }, null);
        } else {
            applyResolvedActivity({ activity_id: QINGMEI_BREW_ACTIVITY_ID, name: qingMeiWindow.name }, { activity_id: QINGMEI_DAILY_ACTIVITY_ID }, null);
        }
        return true;
    }

    async function queryQingMeiReply(): Promise<any> {
        return operateQingMei(types.QueryActivityRequest, {
            activity_id: resolvedBrewActivityId,
            operate_type: QUERY_QINGMEI_OPERATE_TYPE,
        });
    }

    function qingMeiIngredients(bagReply: any): any[] {
        return getBagItems(bagReply)
            .filter((item: any) => int64Number(item?.id) === resolvedItemId && BigInt(int64String(item?.count)) > 0n)
            .map((item: any) => {
                const mutantTypes = (Array.isArray(item?.mutant_types) ? item.mutant_types : (Array.isArray(item?.mutantTypes) ? item.mutantTypes : []))
                    .map(int64String)
                    .filter((value: string) => value !== '0');
                const mutantEffects = getMutantEffectsByIds(mutantTypes);
                const uid = int64String(item?.uid);
                return {
                    ...itemDto(item),
                    uid,
                    mutantTypes,
                    mutantEffects,
                    mutantTypeNames: mutantEffects.map((effect: any) => effect.name),
                    key: `${uid}:${mutantTypes.join(',')}`,
                };
            });
    }

    function qingMeiDto(reply: any, ingredients: any[] | null = null) {
        const activity = reply?.data?.activity;
        const brew = reply?.data?.qingmei_brew || {};
        const quote = reply?.qingmei_quote || reply?.data?.qingmei_quote || null;
        const dailySeed = reply?.data?.qingmei_daily_seed || null;
        const currentRound = int64Number(brew.current_round);
        const started = int64Number(brew.base_gold) > 0;
        const maxRounds = Math.max(1, int64Number(brew.max_rounds) || 3);
        const quotePrices = (Array.isArray(brew.quote_prices) ? brew.quote_prices : []).map(int64String);
        const quoteTotals = (Array.isArray(brew.quote_totals) ? brew.quote_totals : []).map(int64String);
        const rules = textContent(activity?.extra);
        const dailySeedClaimed = qingMeiSeedClaimedDateKey === getSystemDateKey() || !!dailySeed?.claimed;
        return {
            activityId: int64String(activity?.activity_id) === '0' ? resolvedBrewActivityId : int64String(activity?.activity_id),
            dailyActivityId: resolvedDailyActivityId,
            name: bytesToText(activity?.name) || resolvedActivityName,
            title: bytesToText(activity?.name) || resolvedActivityName,
            startTime: int64String(activity?.begin_time),
            endTime: int64String(activity?.end_time),
            rules,
            ingredient: itemDto({ item_id: resolvedItemId, count: ingredients?.reduce((sum: bigint, item: any) => sum + BigInt(item.count), 0n).toString() || '0' }),
            ingredients: ingredients || [],
            balance: ingredients === null ? null : ingredients.reduce((sum: bigint, item: any) => sum + BigInt(item.count), 0n).toString(),
            balanceKnown: ingredients !== null,
            baseGold: int64String(brew.base_gold),
            basePrice: int64String(brew.base_price),
            guaranteedPrice: int64String(brew.guaranteed_price),
            currentRound,
            started,
            maxRounds,
            finished: !!brew.finished,
            quotePrices,
            quoteTotals,
            quote: quote ? {
                round: int64Number(quote.round),
                unitPrice: int64String(quote.unit_price),
                totalGold: int64String(quote.total_gold),
                doubled: !!quote.doubled,
            } : null,
            dailySeed: {
                claimed: dailySeedClaimed,
                grantId: dailySeed ? int64String(dailySeed?.grant?.grant_id) : String(resolvedGrantId),
                reward: itemDto(dailySeed?.grant?.item),
            },
            actions: {
                claimSeed: { enabled: !dailySeedClaimed, available: !dailySeedClaimed },
                start: { enabled: ingredients === null || ingredients.length > 0, available: ingredients === null || ingredients.length > 0 },
                continue: { enabled: currentRound < maxRounds && !brew.finished && int64Number(brew.base_gold) > 0, available: currentRound < maxRounds && !brew.finished && int64Number(brew.base_gold) > 0 },
                settle: { enabled: quoteTotals.length > 0 || !!brew.finished, available: quoteTotals.length > 0 || !!brew.finished },
            },
        };
    }

    async function getCurrentQingMeiActivity() {
        if (!(await resolveQingMeiActivities())) return null;

        const reply = await queryQingMeiReply();
        let ingredients: any[] | null = null;
        try {
            ingredients = qingMeiIngredients(await getBag());
        } catch {}
        return qingMeiDto(reply, ingredients);
    }

    async function claimQingMeiDailySeed() {
        return serializeMutation(async () => {
            let reply: any = null;
            let alreadyClaimed = false;
            try {
                await resolveQingMeiActivities();
                const grantId = resolvedGrantId;
                reply = await operateQingMei(types.ClaimQingMeiDailySeedRequest, {
                    activity_id: resolvedDailyActivityId,
                    operate_type: CLAIM_QINGMEI_SEED_OPERATE_TYPE,
                    params: { grant_id: grantId },
                }, [QINGMEI_DAILY_ALREADY_CLAIMED_CODE]);
            } catch (error: any) {
                if (!(error instanceof GatewayError) || error.code !== QINGMEI_DAILY_ALREADY_CLAIMED_CODE) {
                    throw error;
                }
                alreadyClaimed = true;
            }
            qingMeiSeedClaimedDateKey = getSystemDateKey();
            return {
                rewards: (Array.isArray(reply?.rewards) ? reply.rewards : []).map(itemDto),
                message: alreadyClaimed ? `今日${resolvedItemId === QIONGNIANG_ITEM_ID ? '黑布林' : '青梅'}种子已经领取，无需重复领取` : `${resolvedItemId === QIONGNIANG_ITEM_ID ? '黑布林' : '青梅'}种子领取成功`,
                snapshot: await getActivityCenterSnapshot(),
            };
        });
    }

    async function startQingMeiBrew(input: unknown) {
        return serializeMutation(async () => {
            await resolveQingMeiActivities();
            const bagReply = await getBag();
            const candidates = qingMeiIngredients(bagReply);
            let requested: any[];
            if (Array.isArray(input)) {
                requested = input;
            } else {
                const legacyCount = positiveDecimal(input, 'INVALID_QINGMEI_COUNT', 'count');
                const candidate = candidates.find((item: any) => BigInt(item.count) >= BigInt(legacyCount));
                requested = [{ uid: candidate?.uid, count: legacyCount }];
            }
            if (requested.length === 0) throw businessError('INVALID_QINGMEI_INGREDIENTS', `至少选择一组${resolvedItemId === QIONGNIANG_ITEM_ID ? '黑布林' : '青梅'}`);
            const seenUids = new Set<string>();
            const ingredients = requested.map((entry: any) => {
                const uid = positiveDecimal(entry?.uid, 'INVALID_QINGMEI_UID', 'uid');
                const count = positiveDecimal(entry?.count, 'INVALID_QINGMEI_COUNT', 'count');
                if (seenUids.has(uid)) throw businessError('DUPLICATE_QINGMEI_UID', `${resolvedItemId === QIONGNIANG_ITEM_ID ? '黑布林' : '青梅'} UID ${uid} 重复`);
                seenUids.add(uid);
                const candidate = candidates.find((item: any) => item.uid === uid);
                if (!candidate || BigInt(candidate.count) < BigInt(count)) {
                    throw businessError('INSUFFICIENT_QINGMEI', `${resolvedItemId === QIONGNIANG_ITEM_ID ? '黑布林' : '青梅'} UID ${uid} 数量不足`);
                }
                return { uid, count };
            });
            const totalCount = ingredients.reduce((sum: bigint, item: any) => sum + BigInt(item.count), 0n).toString();
            const reply = await operateQingMei(types.StartQingMeiBrewRequest, {
                activity_id: resolvedBrewActivityId,
                operate_type: START_QINGMEI_BREW_OPERATE_TYPE,
                params: { ingredients },
            });
            return {
                activity: qingMeiDto(reply),
                message: `已投入 ${totalCount} 个${resolvedItemId === QIONGNIANG_ITEM_ID ? '黑布林' : '青梅'}开始酿造`,
                snapshot: await getActivityCenterSnapshot(),
            };
        });
    }

    async function continueQingMeiBrew() {
        return serializeMutation(async () => {
            await resolveQingMeiActivities();
            const reply = await operateQingMei(types.ContinueQingMeiBrewRequest, {
                activity_id: resolvedBrewActivityId,
                operate_type: CONTINUE_QINGMEI_BREW_OPERATE_TYPE,
                params: {},
            });
            const quote = reply?.qingmei_quote || reply?.data?.qingmei_quote;
            return {
                quote: quote ? {
                    round: int64Number(quote.round),
                    unitPrice: int64String(quote.unit_price),
                    totalGold: int64String(quote.total_gold),
                    doubled: !!quote.doubled,
                } : null,
                message: quote ? `第 ${int64Number(quote.round)} 轮报价：${int64String(quote.total_gold)} ${resolvedItemId === QIONGNIANG_ITEM_ID ? '金豆豆' : '金币'}` : '酿造进度已更新',
                snapshot: await getActivityCenterSnapshot(),
            };
        });
    }

    async function settleQingMeiBrew() {
        return serializeMutation(async () => {
            await resolveQingMeiActivities();
            let sellMode = QINGMEI_SHARED_SETTLEMENT_MODE;
            try {
                const { checkCanShare } = require('../../share');
                const check = await checkCanShare();
                if (check && check.can_share) {
                    await reportActivityShare(resolvedShareSource, resolvedShareScene);
                } else {
                    sellMode = QINGMEI_NORMAL_SETTLEMENT_MODE;
                }
            } catch {
                sellMode = QINGMEI_NORMAL_SETTLEMENT_MODE;
            }
            const reply = await operateQingMei(types.SettleQingMeiBrewRequest, {
                activity_id: resolvedBrewActivityId,
                operate_type: SELL_QINGMEI_BREW_OPERATE_TYPE,
                params: { settlement_mode: sellMode },
            });
            const settlement = reply?.qingmei_settlement || null;
            const settlementReward = settlement?.reward ? [itemDto(settlement.reward)] : [];
            const rewardName = resolvedItemId === QIONGNIANG_ITEM_ID ? '金豆豆' : '金币';
            const brewName = resolvedItemId === QIONGNIANG_ITEM_ID ? '紫琼酿' : '青梅酿';
            return {
                rewards: settlementReward.length > 0 ? settlementReward : (Array.isArray(reply.rewards) ? reply.rewards : []).map(itemDto),
                settlement: settlement ? {
                    mode: int64Number(settlement.settlement_mode),
                    totalGold: int64String(settlement.total_gold),
                } : { mode: sellMode, totalGold: '0' },
                message: settlement
                    ? (sellMode === QINGMEI_SHARED_SETTLEMENT_MODE
                        ? `分享出售成功（1.5倍），获得 ${int64String(settlement.total_gold)} ${rewardName}`
                        : `普通出售成功，获得 ${int64String(settlement.total_gold)} ${rewardName}`)
                    : (sellMode === QINGMEI_SHARED_SETTLEMENT_MODE
                        ? `${brewName}已按分享奖励出售（1.5倍）`
                        : `${brewName}已按普通价格出售`),
                snapshot: await getActivityCenterSnapshot(),
            };
        });
    }

    return {
        getCurrentQingMeiActivity,
        claimQingMeiDailySeed,
        startQingMeiBrew,
        continueQingMeiBrew,
        settleQingMeiBrew,
    };
}

module.exports = { createQingMeiActivityService };
