<script setup lang="ts">
import type { SettingsState } from '@/stores/setting'
import { NCheckbox, NCheckboxGroup } from 'naive-ui/es/checkbox'
import { computed, ref, watch } from 'vue'
import api, { getApiErrorMessage } from '@/api'
import FnosGameDataStatus from '@/components/fnos/FnosGameDataStatus.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSelect from '@/components/ui/BaseSelect.vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'
import HourInput from '@/components/ui/HourInput.vue'
import RanchCubPriority from './RanchCubPriority.vue'

export type AutomationSettingsFormModel = Pick<
  SettingsState,
  | 'automation'
  | 'fertilizerBuyOrganicCount'
  | 'fertilizerBuyOrganicThresholdHours'
  | 'fertilizerBuyNormalCount'
  | 'fertilizerBuyNormalThresholdHours'
  | 'fertilizerBuyCheckIntervalMinutes'
  | 'autoAcceptFriendMinLevel'
  | 'autoAcceptRequireOwnLevel'
  | 'autoAcceptHarvestStealEnabled'
  | 'autoAcceptHarvestStealHarvest'
  | 'autoAcceptHarvestStealSteal'
> & { emailClaimHour: number | string }
& Partial<Pick<SettingsState, 'fnosIllustratedAuto' | 'fnosQiongniangAuto' | 'fnosQuietPriority' | 'fnosRanch' | 'fnosGrassLands' | 'fnosSolar' | 'travelAuto' | 'friendRabbitTargetGids'>> // 图鉴、自己收菜优先 / 空闲时只保留心跳、牧场增强、牧草地、节令日历、琼酿换万金、川蜀纪行、放兔子

const props = withDefaults(defineProps<{
  inRanch?: boolean
  panel?: 'automation' | 'strategy'
  /** 页面级统一保存时隐藏表单自带的底部按钮。 */
  hideSave?: boolean
  ranchAnimalOptions?: Array<{ value: number, label: string, kind: string }>
  ranchAnimalOptionsLoading?: boolean
  ranchAnimalOptionsError?: string
  accountId?: string
  connected?: boolean
  saving: boolean
  fertilizerLandTypeOptions: Array<{ label: string, value: string }>
  fertilizerOptions: Array<{ label: string, value: string }>
}>(), { inRanch: false, panel: 'automation', ranchAnimalOptions: () => [], accountId: '', connected: false })

const emit = defineEmits<{
  save: []
  reloadAnimals: []
}>()

const settings = defineModel<AutomationSettingsFormModel>({ required: true })
const ripeningOnly = computed(() => ['normal_ripen', 'organic_ripen'].includes(settings.value.automation.fertilizer ?? 'none'))

interface RabbitFriendItem { gid: number | string, name?: string, remark?: string }
const rabbitFriends = ref<RabbitFriendItem[]>([])
const rabbitFriendsError = ref('')
const rabbitFriendsLoading = ref(false)
const rabbitManualGid = ref('')

const rabbitTargetGids = computed<number[]>({
  get: () => Array.isArray(settings.value.friendRabbitTargetGids) ? settings.value.friendRabbitTargetGids : [],
  set: (value) => {
    settings.value.friendRabbitTargetGids = [...new Set((value || []).map(Number).filter(gid => Number.isFinite(gid) && gid > 0))]
  },
})

const rabbitFriendOptions = computed(() => {
  const list = rabbitFriends.value
    .filter(friend => Number(friend.gid) > 0)
    .map(friend => ({
      gid: Number(friend.gid),
      label: `${String(friend.remark || friend.name || '').trim() || '未命名'}（GID ${friend.gid}）`,
    }))
  for (const gid of rabbitTargetGids.value) {
    if (!list.some(item => item.gid === gid))
      list.unshift({ gid, label: `GID ${gid}` })
  }
  return list
})

function rabbitHeaders() {
  return { 'x-account-id': String(props.accountId || '') }
}

async function loadRabbitFriends(force = false) {
  if (!props.accountId)
    return
  rabbitFriendsLoading.value = true
  rabbitFriendsError.value = ''
  try {
    if (!force) {
      const cache = await api.get('/api/friends/cache', { headers: rabbitHeaders(), skipErrorToast: true } as any).catch(() => null)
      if (cache?.data?.ok && Array.isArray(cache.data.data) && cache.data.data.length > 0) {
        rabbitFriends.value = cache.data.data
        return
      }
    }
    const res = await api.get('/api/friends', { headers: rabbitHeaders(), skipErrorToast: true, params: force ? { forceSync: 'true' } : {} } as any)
    rabbitFriends.value = Array.isArray(res.data?.data) ? res.data.data : []
    if (!rabbitFriends.value.length)
      rabbitFriendsError.value = '好友列表为空，账号运行后可刷新，或直接填写 GID'
  }
  catch (error: any) {
    rabbitFriendsError.value = `读取好友列表失败：${getApiErrorMessage(error, '未知错误')}`
  }
  finally {
    rabbitFriendsLoading.value = false
  }
}

function toggleRabbitTarget(gid: number, checked: boolean) {
  const next = new Set(rabbitTargetGids.value)
  if (checked)
    next.add(gid)
  else
    next.delete(gid)
  rabbitTargetGids.value = [...next]
}

function addRabbitManualGid() {
  const gid = Number.parseInt(String(rabbitManualGid.value || ''), 10)
  if (!Number.isSafeInteger(gid) || gid <= 0)
    return
  toggleRabbitTarget(gid, true)
  rabbitManualGid.value = ''
}

watch(() => [props.accountId, settings.value.automation.friend, settings.value.automation.friend_rabbit], () => {
  if (props.accountId && settings.value.automation.friend && settings.value.automation.friend_rabbit)
    void loadRabbitFriends()
}, { immediate: true })
const ripeningEnabled = computed(() => ripeningOnly.value || settings.value.automation.fertilizer === 'smart')
const ripeningFertilizerLabel = computed(() => settings.value.automation.fertilizer === 'normal_ripen' ? '普通化肥' : '有机化肥')
const ranchSwitches = [
  ['ranch_harvest', '自动收获'],
  ['ranch_produce', '自动生产'],
  ['ranch_buy', '自动补栏（金券）'],
  ['ranch_activate_shed', '自动解锁一级棚（免费）'],
  ['ranch_upgrade', '自动升级建筑（金券）'],
  ['ranch_sell', '自动出售产物'],
  ['ranch_market_organic_poop', '集市粑粑兑换有机化肥'],
  ['ranch_market_organic_pinecone', '集市松果兑换有机化肥'],
  ['ranch_clean', '自动清理'],
  ['ranch_grass', '自动补充牧草'],
  ['ranch_grass_buy', '牧草不足时购买（金券）'],
  ['ranch_fill_cans', '自动填充库存罐头'],
  ['ranch_feed_normal', '普通罐头', 'ranch_feed_normal_stage'],
  ['ranch_feed_organic', '有机罐头', 'ranch_feed_organic_stage'],
  ['ranch_task', '自动领取任务奖励'],
  ['ranch_illustrated', '自动领取图鉴奖励'],
  ['ranch_share', '每日分享礼包'],
  ['ranch_daily_benefit', '每日商城福利'],
] as const
// 2026-11-17 给好友加牧草的来源
const fnosFriendFeedSources = [
  { value: 'warehouse', label: '仓库牧草（默认）' },
  { value: 'gold', label: '金币（约 60/份）' },
]
const ranchFriendSwitches = [
  ['ranch_friend_steal', '自动偷取产物'],
  ['ranch_friend_produce', '自动帮忙生产'],
  ['ranch_friend_clean', '自动清理'],
  ['ranch_stroke', '自动抚摸动物'],
  ['ranch_friend_mosquito', '自动放蚊子'],
] as const
const ranchStrategies = [
  { label: '按已解锁等级', value: 'level' },
  { label: '指定动物', value: 'preferred' },
  { label: '优先背包幼崽', value: 'bag_priority' },
]
const ranchFeedStages = [
  { label: '可喂养时就用', value: 'any' },
  { label: '仅最长阶段', value: 'longest' },
  { label: '成长期 · 加速到生产期', value: 'to_production' },
  { label: '成熟期 · 距收获 10 分钟内', value: 'near_harvest' },
]
</script>

<template>
  <div class="space-y-4">
    <div class="automation-card-layout" :class="{ 'automation-card-layout--single': inRanch }">
      <div v-if="inRanch" class="automation-card-column">
        <section class="farm-card rounded-2xl p-4">
          <div class="mb-4 flex items-start gap-3">
            <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg bg-green-50 text-green-600 dark:bg-green-900/25 dark:text-green-400">
              <span class="i-fa-solid-paw text-xl" />
            </div>
            <div>
              <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
                {{ panel === 'strategy' ? '养殖策略' : '日常牧场' }}
              </h4>
              <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                {{ panel === 'strategy' ? '按窝和棚的空位补栏' : '管理生产、收获、补栏与每日奖励' }}
              </p>
            </div>
          </div>
          <div v-if="panel === 'automation'" class="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div
              v-for="[key, label, stageKey] in ranchSwitches"
              :key="key"
              class="automation-setting-item"
              :class="{ 'ranch-feed-setting': stageKey }"
            >
              <BaseSwitch v-model="settings.automation[key]" :label="stageKey ? `${label}喂养` : label" :disabled="key === 'ranch_grass_buy' && !settings.automation.ranch_grass" />
              <BaseSelect
                v-if="stageKey"
                v-model="settings.automation[stageKey]"
                :label="`${label}使用时机`"
                :aria-label="`${label}使用时机`"
                size="small"
                :options="ranchFeedStages"
                :disabled="!settings.automation[key]"
              />
            </div>
            <div class="col-span-full text-xs text-gray-500 dark:text-gray-400">
              松果和粑粑可分别兑换，到访或到账后自动核对集市。
            </div>
            <div class="automation-setting-item">
              <BaseInput v-model.number="settings.automation.ranch_grass_threshold_percent" class="w-full" label="牧草余量不超过（%）时补充" type="number" min="1" max="100" step="1" :disabled="!settings.automation.ranch_grass" />
            </div>
            <div class="automation-setting-item">
              <BaseInput v-model.number="settings.automation.ranch_check_minutes" class="w-full" label="巡查间隔（分钟）" type="number" min="1" max="60" step="1" />
              <!-- 2026-11-17 农牧严格交替后此项不再决定何时进牧场 -->
              <p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
                农场和牧场轮流进行，这一项不再决定何时进牧场。
              </p>
            </div>
          </div>
          <div v-if="panel === 'automation'" class="mt-4">
            <h4 class="mb-2 text-sm font-bold">
              好友互动
            </h4>
            <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div v-for="[key, label] in ranchFriendSwitches" :key="key" class="automation-setting-item">
                <BaseSwitch v-model="settings.automation[key]" :label="label" />
              </div>
            </div>
          </div>
          <div v-else class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <BaseSelect v-model="settings.automation.ranch_strategy" label="养殖策略" :options="ranchStrategies" />
            <BaseSelect v-if="settings.automation.ranch_strategy === 'bag_priority'" v-model="settings.automation.ranch_bag_fallback" label="同类幼崽用完后" :options="ranchStrategies.slice(0, 2)" />
            <template v-if="settings.automation.ranch_strategy === 'preferred' || settings.automation.ranch_strategy === 'bag_priority' && settings.automation.ranch_bag_fallback === 'preferred'">
              <p v-if="ranchAnimalOptionsLoading" class="col-span-full text-sm text-gray-500 dark:text-gray-400" role="status">
                正在读取牧场动物选项…
              </p>
              <div v-else-if="ranchAnimalOptionsError" class="col-span-full flex flex-wrap items-center gap-2">
                <p class="text-sm text-red-600 dark:text-red-400" role="alert">
                  {{ ranchAnimalOptionsError }}
                </p>
                <BaseButton variant="secondary" size="sm" @click="emit('reloadAnimals')">
                  重试
                </BaseButton>
              </div>
              <template v-else>
                <BaseSelect v-model="settings.automation.ranch_coop_animal" label="窝 · 指定动物" :options="[{ value: 0, label: '不购买' }, ...ranchAnimalOptions.filter(animal => animal.kind === '窝')]" />
                <BaseSelect v-model="settings.automation.ranch_shed_animal" label="棚 · 指定动物" :options="[{ value: 0, label: '不购买' }, ...ranchAnimalOptions.filter(animal => animal.kind === '棚')]" />
              </template>
            </template>
          </div>
          <RanchCubPriority
            v-if="panel === 'strategy' && settings.automation.ranch_strategy === 'bag_priority'"
            v-model="settings.automation"
            :account-id="accountId"
            :connected="connected"
            class="mt-4"
          />
        </section>

        <!-- 2026-11-16 牧场增强：轮换值守、小号等大号、牧场图鉴、好友牧场（2026-11-17 起随后移到「牧场 → 策略」页，随「保存牧场策略」保存到 fnosRanch） -->
        <section v-if="panel === 'automation' && settings.fnosRanch" class="farm-card rounded-2xl p-4" data-testid="fnos-ranch">
          <div class="mb-4 flex items-start gap-3">
            <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg bg-sky-50 text-sky-600 dark:bg-sky-900/25 dark:text-sky-400">
              <span class="i-carbon-repeat text-xl" />
            </div>
            <div>
              <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
                飞牛增强
              </h4>
              <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                小号等大号；牧场图鉴；活动奖励；给好友加牧草
              </p>
            </div>
          </div>
          <!-- 2026-12-09 云端作物/种子/物品对照数据：版本与最后同步时间 -->
          <FnosGameDataStatus class="mb-3" />
          <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.fnosRanch.altHold" label="小号：货架产物先等大号偷" />
            </div>
            <div class="automation-setting-item">
              <BaseInput v-model.number="settings.fnosRanch.altHoldFallbackMinutes" class="w-full" label="农场超时为 0 时牧场最长等（分钟）" type="number" min="5" max="720" step="5" :disabled="!settings.fnosRanch.altHold" />
            </div>
            <div class="automation-setting-item">
              <!-- 2026-11-17 普通图鉴 + 巨大图鉴（重量分等级奖励），默认开，约 30 分钟检查一次，有红点时提前 -->
              <BaseSwitch v-model="settings.fnosRanch.illustratedAutoClaim" label="牧场图鉴 / 巨大图鉴奖励自动领取" title="自动领普通图鉴和巨大图鉴奖励，约 30 分钟检查一次，空闲静默时暂停。" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.fnosRanch.illustratedAutoComplete" label="自动完成牧场图鉴（买幼崽优先缺的）" />
            </div>
            <div class="automation-setting-item">
              <!-- 牧歌初启成长手册：已完成任务奖励 + 积分档位奖励，默认开 -->
              <BaseSwitch v-model="settings.fnosRanch.mugeAutoClaim" label="牧歌初启成长手册奖励自动领取" title="自动领已完成的成长手册奖励，约 30 分钟检查一次。" />
            </div>
            <div class="automation-setting-item">
              <!-- 2026-12-09 以薯换福（农场活动）：只领每日免费红薯种子，默认开；兑换 / 卖蜜薯抓包里没有，未做 -->
              <BaseSwitch v-model="settings.fnosRanch.yishuAutoClaimSeed" label="以薯换福：每日红薯种子自动领取" title="每天自动领一次免费红薯种子，领过或活动结束后不再领。" data-testid="fnos-yishu-seed" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.fnosRanch.friendFeed" label="给好友加牧草" />
            </div>
            <!-- 2026-11-17 加草来源：默认用农场仓库牧草（7001），可改金币 -->
            <div class="automation-setting-item">
              <BaseSelect v-model="settings.fnosRanch.friendFeedSource" label="加草来源" :options="fnosFriendFeedSources" :disabled="!settings.fnosRanch.friendFeed" />
            </div>
            <div class="automation-setting-item">
              <BaseInput v-model.number="settings.fnosRanch.friendFeedPerTime" class="w-full" label="每个好友每次最多加（份）" type="number" min="1" max="500" step="1" :disabled="!settings.fnosRanch.friendFeed" />
            </div>
            <div class="automation-setting-item">
              <BaseInput v-model.number="settings.fnosRanch.friendFeedGoldKeep" class="w-full" label="自己金币低于此值不加（金币来源）" type="number" min="0" max="999999999" step="1000" :disabled="!settings.fnosRanch.friendFeed || settings.fnosRanch.friendFeedSource !== 'gold'" />
            </div>
          </div>
          <p class="mt-3 text-xs text-gray-500 leading-relaxed dark:text-gray-400">
            小号货架先等大号偷再收，加草和活动按开关自动处理；以薯换福的福气币兑换和卖蜜薯不自动做。
          </p>
        </section>
      </div>

      <div v-if="!inRanch" class="automation-card-column">
        <section class="farm-card rounded-2xl p-4">
          <div class="mb-4 flex items-start gap-3">
            <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg bg-green-50 text-green-600 dark:bg-green-900/25 dark:text-green-400">
              <span class="i-carbon-sprout text-xl" />
            </div>
            <div>
              <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
                日常农场
              </h4>
              <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                管理巡田、种植、任务和产出处理
              </p>
            </div>
          </div>

          <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.farm" class="automation-setting-item" label="自动种植收获" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.farm_harvest_tiangong" label="自动收获天工作物" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.farm_push" class="automation-setting-item" label="推送触发巡田" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.farm_rabbit_click" class="automation-setting-item" label="自动点击自家小兔子" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.skip_own_weed_bug" class="automation-setting-item" label="巡田时跳过一键务农" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.land_upgrade" class="automation-setting-item" label="自动升级土地" />
            </div>
            <!-- 2026-11-16 最后 X 块地只种牧草 -->
            <template v-if="settings.fnosGrassLands">
              <div class="automation-setting-item" data-testid="fnos-grass-lands">
                <BaseInput v-model.number="settings.fnosGrassLands.count" class="w-full" label="最后 X 块地只种牧草（0=关闭）" type="number" min="0" max="24" step="1" />
              </div>
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.fnosGrassLands.autoBuy" :disabled="!settings.fnosGrassLands.count" label="牧草种子不够时自动买" />
              </div>
              <p v-if="settings.fnosGrassLands.count > 0" class="text-xs text-gray-500 leading-relaxed sm:col-span-2 dark:text-gray-400">
                最后 {{ settings.fnosGrassLands.count }} 块空地只种牧草，种子不够时{{ settings.fnosGrassLands.autoBuy ? '自动购买' : '先空着' }}。
              </p>
            </template>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.task" class="automation-setting-item" label="自动做任务" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.sell" class="automation-setting-item" label="自动卖果实" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.fertilizer_gift" class="automation-setting-item" label="自动填充化肥" />
            </div>
            <div class="automation-setting-item">
              <HourInput
                v-model="settings.emailClaimHour"
                class="w-full"
                label="自动邮箱领取（时）"
                help="默认 10 时，每天检查一次；0 时为午夜。加减到边界会循环。"
              />
            </div>
            <div v-if="settings.fnosQiongniangAuto" class="automation-setting-item" data-testid="fnos-qiongniang-auto">
              <BaseSwitch v-model="settings.fnosQiongniangAuto.enabled" class="automation-setting-item" label="琼酿换万金：自动领种子、酿造、升级并分享出售" />
            </div>
          </div>
        </section>

        <section class="farm-card rounded-2xl p-4">
          <div class="mb-4 flex items-start gap-3">
            <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-600 dark:bg-amber-900/25 dark:text-amber-400">
              <span class="i-carbon-chemistry text-xl" />
            </div>
            <div>
              <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
                施肥管理
              </h4>
              <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                设置施肥策略、范围和化肥补充
              </p>
            </div>
          </div>

          <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.fertilizer_buy_organic" class="automation-setting-item" label="自动购买有机化肥" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.fertilizer_buy_normal" class="automation-setting-item" label="自动购买无机化肥" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.fertilizer_multi_season" class="automation-setting-item" label="多季补肥" :disabled="ripeningOnly" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.show_manual_fertilizer" class="automation-setting-item" label="显示手动施肥按钮" />
            </div>
          </div>

          <div
            v-if="settings.automation.fertilizer_buy_organic || settings.automation.fertilizer_buy_normal"
            class="mt-3 rounded-lg bg-green-50 p-3 text-sm space-y-3 dark:bg-green-900/20"
          >
            <div v-if="settings.automation.fertilizer_buy_organic" class="space-y-2">
              <div class="text-green-700 font-medium dark:text-green-400">
                有机化肥设置
              </div>
              <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <BaseInput v-model.number="settings.fertilizerBuyOrganicCount" label="购买数量" type="number" min="1" max="10000" />
                <BaseInput v-model.number="settings.fertilizerBuyOrganicThresholdHours" label="触发阈值 (小时)" type="number" min="1" max="990" />
              </div>
            </div>
            <div v-if="settings.automation.fertilizer_buy_normal" class="space-y-2">
              <div class="text-green-700 font-medium dark:text-green-400">
                无机化肥设置
              </div>
              <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <BaseInput v-model.number="settings.fertilizerBuyNormalCount" label="购买数量" type="number" min="1" max="10000" />
                <BaseInput v-model.number="settings.fertilizerBuyNormalThresholdHours" label="触发阈值 (小时)" type="number" min="1" max="990" />
              </div>
            </div>
            <BaseInput v-model.number="settings.fertilizerBuyCheckIntervalMinutes" label="检测间隔 (分钟)" type="number" min="1" max="1440" />
            <p class="text-xs text-gray-500 dark:text-gray-400">
              系统会按检测间隔检查化肥余量，低于阈值时自动购买。两种化肥同时开启时优先购买有机化肥。
            </p>
          </div>

          <div class="mt-3 border border-amber-200 rounded-lg bg-amber-50/60 p-3 dark:border-amber-800/60 dark:bg-amber-900/10">
            <div class="mb-2 text-sm text-amber-800 font-medium dark:text-amber-300">
              施肥范围
            </div>
            <NCheckboxGroup v-model:value="settings.automation.fertilizer_land_types">
              <div class="grid grid-cols-2 gap-2 md:grid-cols-3">
                <NCheckbox
                  v-for="option in fertilizerLandTypeOptions"
                  :key="option.value"
                  :value="option.value"
                >
                  {{ option.label }}
                </NCheckbox>
              </div>
            </NCheckboxGroup>
            <p class="mt-2 text-xs text-gray-500 dark:text-gray-400">
              仅对选中土地类型的地块执行施肥策略。
            </p>
          </div>

          <div class="mt-3 space-y-3">
            <BaseSelect v-model="settings.automation.fertilizer" label="施肥策略" :options="fertilizerOptions" />
            <div
              v-if="ripeningEnabled"
              class="flex flex-wrap gap-4 rounded-lg bg-amber-50 p-3 text-sm dark:bg-amber-900/20"
            >
              <BaseInput
                v-model.number="settings.automation.fertilizer_smart_seconds"
                label="快成熟判定秒数"
                type="number"
                min="30"
                max="3600"
                class="w-40"
              />
              <span class="flex items-end pb-2 text-xs text-gray-500 dark:text-gray-400">
                距离成熟时间 ≤ 此秒数时施{{ ripeningFertilizerLabel }}（默认 300 秒）
              </span>
              <p v-if="ripeningOnly" class="w-full text-xs text-gray-500 dark:text-gray-400">
                只在巡田时催熟，不在播种后提前施肥；每季独立判断，不受「多季补肥」开关影响。
              </p>
            </div>
          </div>
        </section>
      </div>

      <div v-if="!inRanch" class="automation-card-column">
        <!-- [fnos-fork] 2026-12-10 节令日历是农场策略：从牧场「飞牛增强」挪到这里，随「保存自动控制」写入 fnosSolar -->
        <section v-if="settings.fnosSolar" class="farm-card rounded-2xl p-4" data-testid="fnos-solar">
          <div class="mb-4 flex items-start gap-3">
            <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-600 dark:bg-amber-900/25 dark:text-amber-400">
              <span class="i-carbon-calendar text-xl" />
            </div>
            <div>
              <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
                节令日历
              </h4>
              <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                节令奖励自动领取；节令问题自动答题
              </p>
            </div>
          </div>
          <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.fnosSolar.solarAutoClaim" label="节令日历：节令奖励自动领取" title="每个节令开放期间（约 7 天）可免费领一次基础奖励，季度奖励在服务器标记可领时一起领；节令 0 点开放后几分钟内领取，没有可领的就睡到下一个节令开放" data-testid="fnos-solar-claim" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.fnosSolar.solarAutoAnswer" label="节令日历：节令问题自动答题" title="按游戏官方配置里的正确答案作答，答对再领一份奖励；配置里没有答案、或这个答案被服务器判错过时跳过并写日志，不随机猜" data-testid="fnos-solar-answer" />
            </div>
          </div>
          <p class="mt-3 text-xs text-gray-500 leading-relaxed dark:text-gray-400">
            节令日历的奖励和答题都免费、不消耗东西；答题只用游戏官方配置里的正确答案，没有答案的新题跳过（日志标签「活动」），请到「节令日历」页面手动答。
          </p>
        </section>

        <section class="farm-card rounded-2xl p-4">
          <div class="mb-4 flex items-start gap-3">
            <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-600 dark:bg-blue-900/25 dark:text-blue-400">
              <span class="i-carbon-user-multiple text-xl" />
            </div>
            <div>
              <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
                好友互动
              </h4>
              <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                管理好友农场互动和好友申请
              </p>
            </div>
          </div>

          <div class="automation-setting-item">
            <BaseSwitch v-model="settings.automation.friend" class="automation-setting-item" label="自动好友互动" />
          </div>
          <div v-if="settings.automation.friend" class="mt-3 rounded-lg bg-blue-50 p-3 dark:bg-blue-900/20">
            <div class="mb-2 text-xs text-blue-700 font-medium dark:text-blue-300">
              互动行为
            </div>
            <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.friend_steal" class="automation-setting-item" label="自动偷菜" />
              </div>
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.friend_help" class="automation-setting-item" label="自动帮忙" />
              </div>
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.friend_bad" class="automation-setting-item" label="自动捣乱" />
              </div>
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.friend_rabbit" class="automation-setting-item" label="自动给好友放小兔子" />
              </div>
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.friend_help_exp_limit" class="automation-setting-item" label="经验满不帮忙" />
              </div>
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.friend_help_protect_dog_ignore_exp_limit" class="automation-setting-item" label="护主犬经验满仍帮忙" />
              </div>
            </div>
            <div v-if="settings.automation.friend_rabbit" class="mt-3 rounded-lg bg-white/70 p-3 dark:bg-gray-900/40">
              <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div class="text-xs text-blue-700 font-medium dark:text-blue-300">
                  放兔子好友（不选则给所有好友放）
                </div>
                <div class="flex gap-2">
                  <BaseButton variant="secondary" size="sm" :loading="rabbitFriendsLoading" @click="loadRabbitFriends(true)">
                    刷新好友
                  </BaseButton>
                  <BaseButton variant="secondary" size="sm" :disabled="rabbitTargetGids.length === 0" @click="rabbitTargetGids = []">
                    清空
                  </BaseButton>
                </div>
              </div>
              <p v-if="rabbitFriendsError" class="mb-2 text-xs text-amber-700 dark:text-amber-300">
                {{ rabbitFriendsError }}
              </p>
              <div v-if="rabbitFriendOptions.length" class="grid max-h-48 grid-cols-1 gap-1 overflow-auto sm:grid-cols-2">
                <label
                  v-for="friend in rabbitFriendOptions"
                  :key="friend.gid"
                  class="flex items-center gap-2 rounded-md px-2 py-1 text-sm text-gray-700 hover:bg-blue-50 dark:text-gray-200 dark:hover:bg-blue-900/30"
                >
                  <NCheckbox
                    :checked="rabbitTargetGids.includes(friend.gid)"
                    @update:checked="(checked: boolean) => toggleRabbitTarget(friend.gid, checked)"
                  />
                  <span class="truncate">{{ friend.label }}</span>
                </label>
              </div>
              <div class="mt-2 flex flex-wrap items-end gap-2">
                <BaseInput v-model="rabbitManualGid" class="min-w-40 flex-1" label="或填写好友 GID" placeholder="例如 4300123456" />
                <BaseButton variant="secondary" size="sm" @click="addRabbitManualGid">
                  加入名单
                </BaseButton>
              </div>
            </div>
          </div>

          <div class="mt-3 rounded-lg bg-blue-50 p-3 space-y-3 dark:bg-blue-900/20">
            <BaseSwitch v-model="settings.automation.friend_auto_accept" class="automation-setting-item" label="自动通过好友申请" />
            <template v-if="settings.automation.friend_auto_accept">
              <div class="grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
                <BaseInput v-model.number="settings.autoAcceptFriendMinLevel" label="最低等级" type="number" min="0" max="200" />
                <BaseSwitch v-model="settings.autoAcceptRequireOwnLevel" class="automation-setting-item" label="不低于自己等级" />
              </div>
              <p class="text-xs text-gray-500 dark:text-gray-400">
                最低等级设为 0 表示不限制固定等级；开启等级条件时需同时满足所有条件。
              </p>
              <div class="flex flex-wrap items-end gap-3">
                <BaseSwitch v-model="settings.autoAcceptHarvestStealEnabled" class="automation-setting-item" label="收偷比过滤" />
                <BaseInput
                  v-model.number="settings.autoAcceptHarvestStealHarvest"
                  label="收获"
                  type="number"
                  min="0"
                  max="9999"
                  class="w-28"
                  :disabled="!settings.autoAcceptHarvestStealEnabled"
                />
                <span class="pb-2 text-xs text-gray-500 dark:text-gray-400">:</span>
                <BaseInput
                  v-model.number="settings.autoAcceptHarvestStealSteal"
                  label="偷菜"
                  type="number"
                  min="1"
                  max="9999"
                  class="w-28"
                  :disabled="!settings.autoAcceptHarvestStealEnabled"
                />
              </div>
              <p class="text-xs text-gray-500 dark:text-gray-400">
                默认按 8:1 比较收获/偷菜数量，不合格的申请会直接拒绝。
              </p>
            </template>
          </div>
        </section>

        <section class="farm-card rounded-2xl p-4">
          <div class="mb-4 flex items-start gap-3">
            <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg bg-violet-50 text-violet-600 dark:bg-violet-900/25 dark:text-violet-400">
              <span class="i-carbon-store text-xl" />
            </div>
            <div>
              <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
                神秘商人
              </h4>
              <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                自动购买商品并接收相关提醒
              </p>
            </div>
          </div>

          <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.mystery_shop_auto_buy" class="automation-setting-item" label="自动购买" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.mystery_shop_arrival_notify" class="automation-setting-item" label="到货提醒" />
            </div>
            <div class="automation-setting-item sm:col-span-2">
              <BaseSwitch
                v-model="settings.automation.mystery_shop_purchase_notify"
                class="automation-setting-item"
                label="购买提醒"
                :disabled="!settings.automation.mystery_shop_auto_buy"
              />
            </div>
          </div>

          <div v-if="settings.automation.mystery_shop_auto_buy" class="mt-3 rounded-lg bg-gray-50 p-3 space-y-3 dark:bg-gray-800/60">
            <div class="text-sm text-gray-800 font-medium dark:text-gray-200">
              允许使用的货币
            </div>
            <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.mystery_shop_allow_gold" class="automation-setting-item" label="金币" />
              </div>
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.mystery_shop_allow_coupon" class="automation-setting-item" label="点券" />
              </div>
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.mystery_shop_allow_gold_bean" class="automation-setting-item" label="金豆豆" />
              </div>
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.mystery_shop_allow_diamond" class="automation-setting-item" label="钻石" />
              </div>
            </div>
            <p class="text-xs text-gray-500 dark:text-gray-400">
              自动购买按标价币种筛选并检查余额，提醒走「系统设置 → 通知设置」。
            </p>
          </div>
          <p v-else class="mt-3 text-xs text-gray-500 dark:text-gray-400">
            到货提醒可单独开启；购买提醒需先打开自动购买。
          </p>
        </section>

        <!-- 自己收菜优先 / 空闲时只保留心跳（2026-11-16 加入，随「保存自动控制」一起保存） -->
        <section v-if="settings.fnosQuietPriority" class="farm-card rounded-2xl p-4" data-testid="fnos-quiet-priority">
          <div class="mb-4 flex items-start gap-3">
            <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600 dark:bg-emerald-900/25 dark:text-emerald-400">
              <span class="i-carbon-flash text-xl" />
            </div>
            <div>
              <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
                收菜优先与空闲
              </h4>
              <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                自己的菜先收；没事做时只保留心跳
              </p>
            </div>
          </div>

          <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.fnosQuietPriority.ownHarvestFirst" class="automation-setting-item" label="自己收菜优先" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.fnosQuietPriority.idleKeepaliveOnly" class="automation-setting-item" label="空闲时只保留心跳" />
            </div>
          </div>
          <div v-if="settings.fnosQuietPriority.ownHarvestFirst" class="grid grid-cols-1 mt-3 gap-3 sm:grid-cols-2">
            <BaseInput v-model.number="settings.fnosQuietPriority.mergeWindowSec" label="连续成熟合并 (秒，0=不合并)" type="number" min="0" max="30" />
          </div>
          <p class="mt-2 text-xs text-gray-500 leading-relaxed dark:text-gray-400">
            自己收菜优先：按自家作物成熟时间准点收，紧接着成熟的地一起收、一起种；开启「先留给大号偷」的小号除外。
          </p>
          <!-- 2026-11-17 按时间表偷菜 / 好友扫描间隔 / 自家提前秒数 -->
          <div class="grid grid-cols-1 mt-3 gap-2 sm:grid-cols-2" data-testid="fnos-timetable">
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.fnosQuietPriority.timetableSteal" class="automation-setting-item" label="按时间表偷菜" />
            </div>
            <!-- 2026-11-17 用户要求「扫描频率做成可填写的，默认 5 分钟」：直接填分钟数（1～60） -->
            <BaseInput v-model.number="settings.fnosQuietPriority.friendScanMinutes" label="好友列表扫描间隔 (分钟，默认 5)" type="number" min="1" max="60" step="1" placeholder="5" data-testid="fnos-friend-scan-minutes" />
            <BaseInput v-model.number="settings.fnosQuietPriority.ownLeadSec" label="自家到期前提前 (秒)" type="number" min="0" max="10" />
          </div>
          <p class="mt-2 text-xs text-gray-500 leading-relaxed dark:text-gray-400">
            按时间表偷菜：记下好友成熟、需帮忙和牧场可偷的时间，到点直接去，优先收自己的。
          </p>
          <div v-if="settings.fnosQuietPriority.idleKeepaliveOnly" class="grid grid-cols-2 mt-3 gap-3">
            <BaseInput v-model.number="settings.fnosQuietPriority.idleMinMinutes" label="每次静默最短 (分钟)" type="number" min="1" max="180" />
            <BaseInput v-model.number="settings.fnosQuietPriority.idleMaxMinutes" label="每次静默最长 (分钟)" type="number" min="1" max="180" />
          </div>
          <p class="mt-2 text-xs text-gray-500 leading-relaxed dark:text-gray-400">
            空闲时只保留心跳：没事做时随机静默一段时间，心跳保持在线，自家作物快成熟时自动恢复。
          </p>
        </section>

        <!-- 图鉴（2026-10-28 加入，2026-11-15 从「活动设置」移到这里，随「保存自动控制」一起保存） -->
        <section v-if="!inRanch && settings.travelAuto !== undefined" class="farm-card rounded-2xl p-4" data-testid="travel-auto">
          <div class="mb-4 flex items-start gap-3">
            <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-600 dark:bg-amber-900/25 dark:text-amber-400">
              <span class="i-carbon-pedestrian text-xl" />
            </div>
            <div>
              <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
                川蜀纪行
              </h4>
              <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                自动领取初始道具和通行证奖励，并在宠物空闲时放置食物与玩具出发旅行。
              </p>
            </div>
          </div>
          <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.travelAuto" class="automation-setting-item" label="川蜀纪行自动控制" />
            </div>
          </div>
        </section>
        <section v-if="settings.fnosIllustratedAuto" class="farm-card rounded-2xl p-4" data-testid="fnos-illustrated-auto">
          <div class="mb-4 flex items-start gap-3">
            <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg bg-sky-50 text-sky-600 dark:bg-sky-900/25 dark:text-sky-400">
              <span class="i-carbon-notebook text-xl" />
            </div>
            <div>
              <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
                图鉴
              </h4>
              <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                <!-- 2026-11-17 -->
                定期检查作物图鉴和变异图鉴奖励，牧场图鉴在「飞牛增强」。
              </p>
            </div>
          </div>

          <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.fnosIllustratedAuto.autoClaimRewards" class="automation-setting-item" label="图鉴奖励自动领取" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.fnosIllustratedAuto.autoComplete" class="automation-setting-item" label="自动完成图鉴" />
            </div>
          </div>
          <p class="mt-3 text-xs text-amber-700 leading-relaxed dark:text-amber-300">
            自动完成图鉴会花金币买缺失种子并优先种下，需要打开「自动种植收获」。
          </p>
        </section>
      </div>
    </div>

    <div v-if="!hideSave" class="flex justify-end gap-2 border-t pt-3 dark:border-gray-700">
      <BaseButton variant="primary" size="sm" :loading="saving" @click="emit('save')">
        保存自动控制
      </BaseButton>
    </div>
  </div>
</template>

<style scoped>
.automation-setting-item {
  display: flex;
  min-height: 42px;
  align-items: center;
  padding: 9px 11px;
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-control);
  background: color-mix(in srgb, var(--ui-surface-strong) 58%, transparent);
}

.automation-card-layout {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: start;
  gap: 1rem;
}

.automation-card-column {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 1rem;
}

.automation-setting-item {
  display: flex;
  min-height: 42px;
  align-items: center;
  padding: 9px 11px;
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-control);
  background: color-mix(in srgb, var(--ui-surface-strong) 58%, transparent);
}

.ranch-feed-setting {
  flex-direction: column;
  align-items: stretch;
  gap: 0.5rem;
}

@media (max-width: 1279px) {
  .automation-card-layout {
    display: block;
  }

  .automation-card-column {
    display: contents;
  }

  .automation-card-layout section {
    margin-bottom: 1rem;
  }
}
.automation-card-layout--single {
  display: block;
}
</style>
