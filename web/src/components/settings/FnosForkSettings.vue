<script setup lang="ts">
/**
 * 飞牛版新增的按账号设置（原先没有）：
 * - 大号/小号：小号成熟作物留给大号偷，大号偷过才自动收获
 * - 2026-11-15：奶茶扩展功能（自动雇佣/工作事项/收益/种子兑换/制作/工资/店铺升级）按用户要求下架；
 *   图鉴奖励领取 / 自动完成图鉴移到「自动控制」（AutomationSettingsForm），随自动控制一起保存。
 * 所在栏目：
 * - section="coop"：设置 → 大小号协作（大号/小号、不偷大号、只给大号放捣乱、在线期间来偷菜自动删除）
 * - section="activity"：设置 → 活动设置（2026-11-17 起说明原有「牧歌初启」活动和牧场每日福利的位置）
 * 接口见 core/src/controllers/admin/fnos-fork-routes.ts；请求经 Axios baseURL，自动带飞牛网关前缀。
 */
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import api, { getApiErrorMessage } from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSelect from '@/components/ui/BaseSelect.vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'
import { useToastStore } from '@/stores/toast'
import { fnosNormalizeStealRatio } from '@/utils/fnos-steal-ratio' // 在线期间来偷菜的自动删除
import { fnosNormalizeQiongniangAuto } from '@/utils/fnos-qiongniang-auto'
import { fnosNormalizeRanch } from '@/utils/fnos-ranch'
import { gatewayPath } from '@/utils/gateway'
const props = defineProps<{ accountId?: string | null, accountName?: string | null, section?: 'coop' | 'activity' }>()
const isCoop = computed(() => props.section === 'coop')
const toast = useToastStore()

interface AltAccount { enabled: boolean, masterGid: number, masterName: string, holdForMaster: boolean, timeoutMinutes: number, skipStealMaster: boolean, badOnlyMaster: boolean }
interface FriendItem { gid: number | string, name?: string }

// holdForMaster「成熟作物先留给大号偷」缺省为 true（旧配置没有该字段时保持原有行为）
const alt = ref<AltAccount>({ enabled: false, masterGid: 0, masterName: '', holdForMaster: true, timeoutMinutes: 0, skipStealMaster: false, badOnlyMaster: false })
// 在线期间来偷菜自动删除，默认关
const stealRatio = ref(fnosNormalizeStealRatio(null))
const stealSaving = ref(false)
const friends = ref<FriendItem[]>([])
const friendsError = ref('')
const loading = ref(false)
const friendsLoading = ref(false)
const altSaving = ref(false)
const manualGid = ref<string | number>('')

// 活动设置：琼酿换万金（自动领取 / 自动酿造）、川蜀纪行、牧歌初启、以薯换福
const qiongniang = ref(fnosNormalizeQiongniangAuto(null))
const travelAuto = ref(true)
const ranchActivity = ref(fnosNormalizeRanch(null))
const activityLoading = ref(false)
const activitySaving = ref(false)
const activityError = ref('')

async function loadActivity() {
  if (!props.accountId || isCoop.value)
    return
  const id = String(props.accountId)
  activityLoading.value = true
  activityError.value = ''
  try {
    const res = await api.get('/api/settings', { headers: headers(), skipErrorToast: true } as any)
    if (id !== String(props.accountId || ''))
      return
    if (!res.data?.ok)
      throw new Error(res.data?.error || '读取活动设置失败')
    const data = res.data.data || {}
    qiongniang.value = fnosNormalizeQiongniangAuto(data.fnosQiongniangAuto)
    travelAuto.value = data.travelAuto !== false
    ranchActivity.value = fnosNormalizeRanch(data.fnosRanch)
  }
  catch (e: any) {
    if (id === String(props.accountId || ''))
      activityError.value = getApiErrorMessage(e, '读取活动设置失败')
  }
  finally {
    if (id === String(props.accountId || ''))
      activityLoading.value = false
  }
}

async function saveActivity() {
  if (!props.accountId)
    return
  activitySaving.value = true
  try {
    const qn = fnosNormalizeQiongniangAuto({ autoClaim: qiongniang.value.autoClaim, autoBrew: qiongniang.value.autoBrew })
    // 只提交活动相关字段；牧歌初启、以薯换福只改 fnosRanch 里的两个开关，其余牧场设置保持不变
    const res = await api.post('/api/settings/save', {
      fnosQiongniangAuto: qn,
      travelAuto: !!travelAuto.value,
      fnosRanch: {
        mugeAutoClaim: !!ranchActivity.value.mugeAutoClaim,
        yishuAutoClaimSeed: !!ranchActivity.value.yishuAutoClaimSeed,
      },
    }, { headers: headers() })
    const data = res.data?.data?.settings || res.data?.data || {}
    if (data.fnosQiongniangAuto)
      qiongniang.value = fnosNormalizeQiongniangAuto(data.fnosQiongniangAuto)
    reportSave(res, '活动设置已保存')
    await loadActivity()
  }
  catch (e: any) {
    toast.error(getApiErrorMessage(e, '保存活动设置失败'))
  }
  finally {
    activitySaving.value = false
  }
}

const friendOptions = computed(() => {
  const list = friends.value
    .filter(f => Number(f.gid) > 0)
    .map(f => ({ label: `${String(f.name || '').trim() || '未命名'}（GID ${f.gid}）`, value: Number(f.gid) }))
  // 已保存的大号不在当前好友列表里时也显示出来
  if (alt.value.masterGid > 0 && !list.some(o => o.value === alt.value.masterGid))
    list.unshift({ label: `${alt.value.masterName || '已选大号'}（GID ${alt.value.masterGid}）`, value: alt.value.masterGid })
  return list
})

const masterGidModel = computed<number | undefined>({
  get: () => alt.value.masterGid > 0 ? alt.value.masterGid : undefined,
  set: (value) => {
    const gid = Number(value) || 0
    alt.value.masterGid = gid
    const f = friends.value.find(item => Number(item.gid) === gid)
    alt.value.masterName = String(f?.name || '').trim()
  },
})

const timeoutModel = computed<number>({
  get: () => alt.value.timeoutMinutes,
  set: (v) => {
    alt.value.timeoutMinutes = Math.max(0, Math.min(10080, Math.floor(Number(v) || 0)))
  },
})

function headers() {
  return { 'x-account-id': String(props.accountId || '') }
}

async function loadFriends(force = false) {
  if (!props.accountId)
    return
  friendsLoading.value = true
  friendsError.value = ''
  try {
    if (!force) {
      const cache = await api.get('/api/friends/cache', { headers: headers(), skipErrorToast: true } as any).catch(() => null)
      if (cache?.data?.ok && Array.isArray(cache.data.data) && cache.data.data.length > 0) {
        friends.value = cache.data.data
        return
      }
    }
    const res = await api.get('/api/friends', { headers: headers(), skipErrorToast: true, params: force ? { forceSync: 'true' } : {} } as any)
    friends.value = Array.isArray(res.data?.data) ? res.data.data : []
    if (!friends.value.length)
      friendsError.value = '好友列表为空（账号需要在运行中才能读取好友，可先启动账号后点「刷新好友」）'
  }
  catch (e: any) {
    friendsError.value = `读取好友列表失败（账号需要在运行中）：${getApiErrorMessage(e, '未知错误')}`
  }
  finally {
    friendsLoading.value = false
  }
}

async function load() {
  // 活动设置栏目目前只是占位，不读取任何接口
  if (!props.accountId || !isCoop.value)
    return
  loading.value = true
  try {
    const [altRes, stealRes] = await Promise.all([
      api.get('/api/fnos/alt-account', { headers: headers() }),
      api.get('/api/fnos/steal-ratio', { headers: headers() }),
    ])
    if (stealRes.data?.ok)
      stealRatio.value = fnosNormalizeStealRatio(stealRes.data.data)
    if (altRes.data?.ok)
      alt.value = { ...alt.value, ...altRes.data.data, holdForMaster: altRes.data.data?.holdForMaster !== false }
  }
  catch (e: any) {
    toast.error(getApiErrorMessage(e, '读取大小号协作设置失败'))
  }
  finally {
    loading.value = false
  }
  loadFriends()
}

function applyManualGid() {
  const gid = Number.parseInt(String(manualGid.value || ''), 10)
  if (!Number.isSafeInteger(gid) || gid <= 0) {
    toast.error('请输入正确的 GID')
    return
  }
  masterGidModel.value = gid
}

function reportSave(res: any, okText: string) {
  if (res.data?.unconfirmed)
    toast.warning(res.data.error || '已保存，账号进程尚未确认')
  else if (res.data?.stopped)
    toast.success(`${okText}（账号未运行，启动后生效）`)
  else
    toast.success(okText)
}

async function saveAlt(okText = '大号/小号设置已保存') {
  if (alt.value.enabled && !(alt.value.masterGid > 0)) {
    toast.error('开启「这是小号」时请先选择大号')
    return
  }
  altSaving.value = true
  try {
    const res = await api.post('/api/fnos/alt-account', alt.value, { headers: headers() })
    if (res.data?.data)
      alt.value = { ...alt.value, ...res.data.data, holdForMaster: res.data.data?.holdForMaster !== false }
    reportSave(res, okText)
  }
  catch (e: any) {
    toast.error(getApiErrorMessage(e, '保存失败'))
  }
  finally {
    altSaving.value = false
  }
}

async function saveStealRatio() {
  stealSaving.value = true
  try {
    const res = await api.post('/api/fnos/steal-ratio', stealRatio.value, { headers: headers() })
    if (res.data?.data)
      stealRatio.value = fnosNormalizeStealRatio(res.data.data)
    reportSave(res, '设置已保存')
  }
  catch (e: any) {
    toast.error(getApiErrorMessage(e, '保存失败'))
  }
  finally {
    stealSaving.value = false
  }
}

watch(() => props.accountId, () => {
  friends.value = []
  friendsError.value = ''
  manualGid.value = ''
  load()
  loadActivity()
}, { immediate: true })

// 手机宽度下设置页标签栏需要横向滚动，进入本栏目时把当前标签滚到可见处
onMounted(() => {
  nextTick(() => {
    const tab = document.querySelector<HTMLElement>('.settings-page .n-tabs-tab--active')
    const scroller = tab?.closest<HTMLElement>('.n-tabs-nav-scroll-content')?.parentElement
    if (tab && scroller && scroller.scrollWidth > scroller.clientWidth)
      scroller.scrollLeft = Math.max(0, tab.offsetLeft - (scroller.clientWidth - tab.offsetWidth) / 2)
  })
})
</script>

<template>
  <div class="space-y-4">
    <div class="flex items-center justify-between">
      <h3 class="flex items-center gap-2 text-lg text-gray-900 font-bold dark:text-gray-100">
        <span :class="isCoop ? 'i-carbon-user-multiple' : 'i-carbon-event'" class="text-lg" />
        {{ isCoop ? '大小号协作' : '活动设置' }}
        <span v-if="accountName" class="ml-2 text-sm text-gray-500 font-normal dark:text-gray-400">
          ({{ accountName }})
        </span>
      </h3>
    </div>

    <!-- 2026-11-17 功能 PR #142 接入「牧歌初启」：活动本身在原有的「活动」页操作（没有自动项），这里只做说明，去掉原「当前没有进行中的活动」占位 -->
    <div v-if="!isCoop" class="farm-card rounded-2xl p-4 text-sm text-gray-600 leading-relaxed space-y-2 dark:text-gray-300" data-testid="fnos-activity-current">
      <div class="flex items-center gap-2 text-base text-gray-900 font-bold dark:text-gray-100">
        <img :src="gatewayPath('/activity-assets/muge/icon.png')" alt="" width="24" height="24" class="h-6 w-6 rounded">
        牧歌初启（牧场活动）
      </div>
      <p>四个玩法在「牧场 → 活动 → 牧歌初启」里手动操作，没有自动领取。</p>
      <p>「每日商城福利」开关在「牧场 → 策略 → 日常牧场」，没事做时才会自动领。</p>
    </div>

    <!-- 活动自动控制开关：琼酿换万金、川蜀纪行、牧歌初启、以薯换福 -->
    <template v-if="!isCoop">
      <div v-if="!accountId" class="py-8 text-center text-gray-500">
        <div class="i-carbon-settings mx-auto mb-2 text-3xl text-gray-400" />
        <p>请先选择账号</p>
      </div>
      <div v-else-if="activityLoading" class="py-4 text-center text-sm text-gray-500">
        <span class="i-carbon-circle-dash mr-1 inline-block animate-spin align-middle" />加载中...
      </div>
      <div v-else-if="activityError" class="farm-card rounded-2xl p-4 text-sm text-amber-700 dark:text-amber-300">
        {{ activityError }}
        <BaseButton class="ml-2" variant="secondary" size="sm" @click="loadActivity">
          重新读取
        </BaseButton>
      </div>
      <div v-else class="fnos-fork-layout" data-testid="activity-settings">
        <section class="fnos-fork-card farm-card rounded-2xl p-4" data-testid="fnos-qiongniang-auto">
          <div class="mb-4 flex items-start gap-3">
            <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg bg-violet-50 text-violet-600 dark:bg-violet-900/25 dark:text-violet-400">
              <span class="i-carbon-chemistry text-xl" />
            </div>
            <div class="min-w-0">
              <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
                琼酿换万金
              </h4>
              <p class="mt-0.5 text-xs text-gray-500 leading-relaxed dark:text-gray-400">
                每天自动领黑布林种子，有黑布林果实时自动酿造、升级并分享出售。
              </p>
            </div>
          </div>
          <div class="fnos-fork-card__body">
            <div class="fnos-setting-item">
              <BaseSwitch v-model="qiongniang.autoClaim" label="自动领取" />
            </div>
            <div class="fnos-setting-item">
              <BaseSwitch v-model="qiongniang.autoBrew" label="自动酿造" />
            </div>
          </div>
        </section>

        <section class="fnos-fork-card farm-card rounded-2xl p-4" data-testid="travel-auto">
          <div class="mb-4 flex items-start gap-3">
            <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-600 dark:bg-amber-900/25 dark:text-amber-400">
              <span class="i-carbon-pedestrian text-xl" />
            </div>
            <div class="min-w-0">
              <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
                川蜀纪行
              </h4>
              <p class="mt-0.5 text-xs text-gray-500 leading-relaxed dark:text-gray-400">
                自动领取初始道具和通行证奖励，并在宠物空闲时放置食物与玩具出发旅行。
              </p>
            </div>
          </div>
          <div class="fnos-fork-card__body">
            <div class="fnos-setting-item">
              <BaseSwitch v-model="travelAuto" label="川蜀纪行自动控制" />
            </div>
          </div>
        </section>

        <section class="fnos-fork-card farm-card rounded-2xl p-4" data-testid="activity-ranch-auto">
          <div class="mb-4 flex items-start gap-3">
            <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg bg-rose-50 text-rose-600 dark:bg-rose-900/25 dark:text-rose-400">
              <span class="i-carbon-events text-xl" />
            </div>
            <div class="min-w-0">
              <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
                其他活动
              </h4>
              <p class="mt-0.5 text-xs text-gray-500 leading-relaxed dark:text-gray-400">
                牧歌初启成长手册奖励与以薯换福每日红薯种子自动领取。
              </p>
            </div>
          </div>
          <div class="fnos-fork-card__body">
            <div class="fnos-setting-item">
              <BaseSwitch v-model="ranchActivity.mugeAutoClaim" label="牧歌初启成长手册奖励自动领取" />
            </div>
            <div class="fnos-setting-item" data-testid="fnos-yishu-seed">
              <BaseSwitch v-model="ranchActivity.yishuAutoClaimSeed" label="以薯换福：每日红薯种子自动领取" />
            </div>
          </div>
        </section>
      </div>
      <div v-if="accountId && !activityLoading && !activityError" class="flex justify-end">
        <BaseButton variant="primary" size="sm" :loading="activitySaving" data-testid="activity-settings-save" @click="saveActivity">
          保存活动设置
        </BaseButton>
      </div>
    </template>

    <div v-else-if="!accountId" class="py-8 text-center text-gray-500">
      <div class="i-carbon-settings mx-auto mb-2 text-3xl text-gray-400" />
      <p>请先选择账号</p>
    </div>

    <div v-else class="fnos-fork-layout">
      <!-- 大号/小号（大小号协作栏目） -->
      <section v-if="isCoop" class="fnos-fork-card farm-card rounded-2xl p-4" data-testid="fnos-alt-account">
        <div class="mb-4 flex items-start gap-3">
          <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-600 dark:bg-amber-900/25 dark:text-amber-400">
            <span class="i-carbon-user-multiple text-xl" />
          </div>
          <div class="min-w-0">
            <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
              大号/小号
            </h4>
            <p class="mt-0.5 text-xs text-gray-500 leading-relaxed dark:text-gray-400">
              把本账号标成小号；开了「成熟作物先留给大号偷」后，自动巡田等大号偷过再收。
            </p>
          </div>
        </div>

        <div v-if="loading" class="py-4 text-center text-sm text-gray-500">
          <span class="i-carbon-circle-dash mr-1 inline-block animate-spin align-middle" />加载中...
        </div>
        <div v-else class="fnos-fork-card__body">
          <div class="fnos-setting-item">
            <BaseSwitch v-model="alt.enabled" label="这是小号" />
          </div>

          <template v-if="alt.enabled">
            <div class="fnos-field-row">
              <div class="min-w-0 flex-1">
                <BaseSelect
                  v-model="masterGidModel"
                  label="大号（从本账号的好友中选择）"
                  :options="friendOptions"
                  filterable
                  :placeholder="friendsLoading ? '正在读取好友列表...' : '请选择大号'"
                />
              </div>
              <BaseButton class="shrink-0" variant="secondary" size="md" :loading="friendsLoading" @click="loadFriends(true)">
                刷新好友
              </BaseButton>
            </div>
            <p v-if="friendsError" class="fnos-hint text-amber-700 dark:text-amber-300">
              {{ friendsError }}
            </p>
            <div v-if="friendsError || !friendOptions.length" class="fnos-field-row">
              <div class="min-w-0 flex-1">
                <BaseInput v-model="manualGid" label="或手动输入大号 GID" placeholder="例如 4300123456" />
              </div>
              <BaseButton class="shrink-0" variant="secondary" size="md" @click="applyManualGid">
                使用
              </BaseButton>
            </div>
            <!-- 成熟作物先留给大号偷：开关（关闭时小号正常收获，超时不生效） -->
            <div class="fnos-setting-item" data-testid="fnos-alt-hold-for-master">
              <BaseSwitch v-model="alt.holdForMaster" label="成熟作物先留给大号偷" />
            </div>
            <template v-if="alt.holdForMaster">
              <BaseInput
                v-model="timeoutModel"
                type="number"
                :min="0"
                :max="10080"
                label="超时后仍收获（分钟，从发现可收时算起，0 = 一直等大号）"
              />
              <p class="fnos-hint text-gray-500 dark:text-gray-400">
                大号偷过或超时后才自动收获。
              </p>
            </template>
            <p v-else class="fnos-hint text-gray-500 dark:text-gray-400">
              已关闭：小号像普通账号一样正常收获自己的地。「不偷大号的菜」「只给大号放捣乱」不受影响。
            </p>
          </template>

          <div class="fnos-fork-card__footer">
            <BaseButton variant="primary" size="sm" :loading="altSaving" @click="saveAlt()">
              保存大号/小号
            </BaseButton>
          </div>
        </div>
      </section>

      <!-- 小号照顾大号（2026.10.21.3，大小号协作栏目） -->
      <section v-if="isCoop" class="fnos-fork-card farm-card rounded-2xl p-4" data-testid="fnos-alt-coop">
        <div class="mb-4 flex items-start gap-3">
          <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg bg-sky-50 text-sky-600 dark:bg-sky-900/25 dark:text-sky-400">
            <span class="i-carbon-partnership text-xl" />
          </div>
          <div class="min-w-0">
            <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
              小号照顾大号
            </h4>
            <p class="mt-0.5 text-xs text-gray-500 leading-relaxed dark:text-gray-400">
              只对已选大号的小号生效，管自动好友巡查，手动操作不受影响。
            </p>
          </div>
        </div>

        <div v-if="loading" class="py-4 text-center text-sm text-gray-500">
          <span class="i-carbon-circle-dash mr-1 inline-block animate-spin align-middle" />加载中...
        </div>
        <div v-else class="fnos-fork-card__body">
          <p v-if="!alt.enabled || !(alt.masterGid > 0)" class="fnos-hint fnos-hint--box bg-gray-50 text-gray-600 dark:bg-gray-800/40 dark:text-gray-300">
            先在左边打开「这是小号」并选择大号，下面的选项才会生效。
          </p>
          <div class="fnos-setting-item">
            <BaseSwitch v-model="alt.skipStealMaster" label="不偷大号的菜" />
          </div>
          <p class="fnos-hint text-gray-500 dark:text-gray-400">
            自动巡查好友时跳过偷大号，帮忙、捣乱照常（受下一项影响）。
          </p>
          <div class="fnos-setting-item">
            <BaseSwitch v-model="alt.badOnlyMaster" label="只给大号放捣乱" />
          </div>
          <p class="fnos-hint text-gray-500 dark:text-gray-400">
            只对大号放草放虫（即使关了「自动捣乱」也会放），并只帮大号缺水的地。
          </p>
          <p class="fnos-hint fnos-hint--box bg-amber-50 text-amber-700 dark:bg-amber-900/20 dark:text-amber-300">
            大号不要打开「巡田时跳过一键务农」，否则草和虫清不及时。
          </p>
          <div class="fnos-fork-card__footer">
            <BaseButton variant="primary" size="sm" :loading="altSaving" @click="saveAlt('小号照顾大号设置已保存')">
              保存
            </BaseButton>
          </div>
        </div>
      </section>

      <!-- 在线期间来偷菜的自动删除 -->
      <section v-if="isCoop" class="fnos-fork-card farm-card rounded-2xl p-4" data-testid="fnos-steal-ratio">
        <div class="mb-4 flex items-start gap-3">
          <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg bg-orange-50 text-orange-600 dark:bg-orange-900/25 dark:text-orange-400">
            <span class="i-carbon-chart-relationship text-xl" />
          </div>
          <div class="min-w-0">
            <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
              在线期间来偷菜
            </h4>
          </div>
        </div>

        <div v-if="loading" class="py-4 text-center text-sm text-gray-500">
          <span class="i-carbon-circle-dash mr-1 inline-block animate-spin align-middle" />加载中...
        </div>
        <div v-else class="fnos-fork-card__body">
          <div class="fnos-setting-item">
            <BaseSwitch v-model="stealRatio.autoDeleteOnlineStealer" label="在线期间来偷菜的自动删除" />
          </div>
          <p class="fnos-hint text-gray-500 dark:text-gray-400">
            只删上线之后新来偷菜的人，默认关，不删大号和小号。
          </p>
          <div class="fnos-fork-card__footer">
            <BaseButton variant="primary" size="sm" :loading="stealSaving" @click="saveStealRatio">
              保存
            </BaseButton>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
/* 与原有「自动控制」卡片一致：≥1280px 两列并排、等高，保存按钮贴底；更窄时上下排列 */
.fnos-fork-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 1rem;
}

@media (min-width: 1280px) {
  .fnos-fork-layout {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    align-items: stretch;
  }
}

.fnos-fork-card {
  display: flex;
  min-width: 0;
  flex-direction: column;
}

.fnos-fork-card__body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 0.75rem;
}

.fnos-fork-card__footer {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  margin-top: auto;
  padding-top: 0.75rem;
  border-top: 1px solid var(--ui-border);
}

/* 开关行沿用原有 automation-setting-item 的外观 */
.fnos-setting-item {
  display: flex;
  min-height: 42px;
  align-items: center;
  padding: 9px 11px;
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-control);
  background: color-mix(in srgb, var(--ui-surface-strong) 58%, transparent);
}

.fnos-field-row {
  display: flex;
  align-items: flex-end;
  gap: 0.5rem;
}

.fnos-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
}

.fnos-hint--box {
  padding: 8px 10px;
  border-radius: var(--ui-radius-control);
}
</style>
