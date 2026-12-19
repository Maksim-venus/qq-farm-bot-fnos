<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onMounted, ref, watch } from 'vue'
import api, { getApiErrorMessage } from '@/api'
import ActivityHeader from '@/components/activity/ActivityHeader.vue'
import ActivityShell from '@/components/activity/ActivityShell.vue'
import { useAccountStore } from '@/stores/account'

interface TravelStack { itemId: number, name: string, count: number }
interface ChuanshuStatus {
  title: string
  activityId: string
  startTime: number | null
  endTime: number | null
  active: boolean
  autoEnabled: boolean
  unlockLevel: number
  playerLevel: number
  pass: { tierCount: number, claimedCount: number, claimableCount: number, unlockedCount: number } | null
  travel: {
    state: 'idle' | 'preparing' | 'traveling' | 'returned'
    petCount: number
    departedAt: number | null
    returnAt: number | null
    initialItemsClaimable: boolean
    placedFood: TravelStack | null
    placedGear: TravelStack | null
    bag: TravelStack[]
  } | null
  travelError: string
  returnClaimSupported: boolean
}

const emit = defineEmits<{ back: [] }>()
const accountStore = useAccountStore()
const { currentAccountId } = storeToRefs(accountStore)
const status = ref<ChuanshuStatus | null>(null)
const loading = ref(false)
const error = ref('')
let sequence = 0

const dateFormatter = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit' })
const timeFormatter = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })

const periodText = computed(() => {
  const s = status.value
  if (!s)
    return ''
  const start = s.startTime ? dateFormatter.format(s.startTime) : ''
  const end = s.endTime ? dateFormatter.format(s.endTime) : ''
  return start && end ? start + ' — ' + end : ''
})

const travelStateText = computed(() => {
  const state = status.value?.travel?.state
  return ({ idle: '空闲，等待出发', preparing: '已放好物品，准备出发', traveling: '旅行中', returned: '已返程，等待领取旅行奖励' } as Record<string, string>)[state || ''] || '未知'
})

const bagText = computed(() => {
  const bag = status.value?.travel?.bag || []
  return bag.length ? bag.map(item => item.name + ' ×' + item.count).join('、') : '空'
})

const placedText = computed(() => {
  const travel = status.value?.travel
  if (!travel || (!travel.placedFood && !travel.placedGear))
    return ''
  return [travel.placedFood, travel.placedGear].filter(Boolean).map(item => item!.name).join(' + ')
})

async function load() {
  const id = String(currentAccountId.value || '')
  const version = ++sequence
  if (!id) {
    status.value = null
    return
  }
  loading.value = true
  error.value = ''
  try {
    const response = await api.get('/api/activity-center/chuanshu', { headers: { 'x-account-id': id }, skipErrorToast: true } as any)
    if (version !== sequence)
      return
    if (!response.data?.ok)
      throw new Error(response.data?.error || '读取川蜀纪行失败')
    status.value = response.data.data
  }
  catch (cause: any) {
    if (version === sequence)
      error.value = getApiErrorMessage(cause, '读取川蜀纪行失败')
  }
  finally {
    if (version === sequence)
      loading.value = false
  }
}

watch(currentAccountId, () => {
  status.value = null
  void load()
})
onMounted(() => void load())
</script>

<template>
  <ActivityShell theme="day">
    <div class="activity-center">
      <ActivityHeader
        title="川蜀纪行"
        :remaining="periodText"
        :loading="loading"
        show-refresh
        @back="emit('back')"
        @refresh="load"
      />
      <div v-if="!currentAccountId" class="activity-state detail-state">
        <strong>请先选择账号</strong><span>活动数据按当前账号加载</span>
      </div>
      <div v-else-if="loading && !status" class="activity-state detail-state">
        <div class="activity-spinner" /><strong>正在加载川蜀纪行</strong>
      </div>
      <template v-else>
        <div v-if="error" class="activity-message" role="status">
          <span>{{ error }}</span><button type="button" :disabled="loading" @click="load">
            重试
          </button>
        </div>
        <main v-if="status" class="activity-content gameplay-content chuanshu-page" data-testid="chuanshu-detail">
          <section class="chuanshu-card">
            <div class="chuanshu-card__head">
              <strong>自动控制</strong>
              <span class="chuanshu-badge" :class="status.autoEnabled ? 'on' : 'off'">{{ status.autoEnabled ? '已开启' : '已关闭' }}</span>
            </div>
            <p>自动领取初始道具和通行证奖励，宠物空闲时放置食物与玩具出发旅行。</p>
            <p class="chuanshu-muted">
              开关在「设置 → 活动设置 → 川蜀纪行」。
            </p>
          </section>

          <section class="chuanshu-card">
            <div class="chuanshu-card__head">
              <strong>纪行通行证</strong>
              <span class="chuanshu-badge" :class="status.active ? 'on' : 'off'">{{ status.active ? '进行中' : '未开放' }}</span>
            </div>
            <dl v-if="status.pass" class="chuanshu-grid">
              <div><dt>档位</dt><dd>{{ status.pass.tierCount }}</dd></div>
              <div><dt>已解锁</dt><dd>{{ status.pass.unlockedCount }}</dd></div>
              <div><dt>已领取</dt><dd>{{ status.pass.claimedCount }}</dd></div>
              <div><dt>可领取</dt><dd>{{ status.pass.claimableCount }}</dd></div>
            </dl>
            <p v-else class="chuanshu-muted">
              当前账号的活动列表里没有找到川蜀纪行通行证。
            </p>
          </section>

          <section class="chuanshu-card">
            <div class="chuanshu-card__head">
              <strong>宠物旅行</strong>
              <span v-if="status.travel" class="chuanshu-badge">{{ travelStateText }}</span>
            </div>
            <p v-if="status.playerLevel > 0 && status.playerLevel < status.unlockLevel" class="chuanshu-muted">
              {{ status.unlockLevel }} 级解锁宠物旅行，当前 {{ status.playerLevel }} 级。
            </p>
            <p v-if="status.travelError" class="chuanshu-muted">
              {{ status.travelError }}
            </p>
            <dl v-if="status.travel" class="chuanshu-list">
              <div v-if="status.travel.returnAt && status.travel.state !== 'idle'">
                <dt>预计返程</dt><dd>{{ timeFormatter.format(status.travel.returnAt) }}</dd>
              </div>
              <div v-if="placedText">
                <dt>已放置</dt><dd>{{ placedText }}</dd>
              </div>
              <div>
                <dt>初始道具</dt><dd>{{ status.travel.initialItemsClaimable ? '可领取' : '已领取' }}</dd>
              </div>
              <div>
                <dt>旅行背包</dt><dd>{{ bagText }}</dd>
              </div>
            </dl>
            <p v-if="!status.returnClaimSupported" class="chuanshu-muted">
              返程后的旅行奖励领取协议尚未确认，目前需要在游戏里手动领取。
            </p>
          </section>
        </main>
      </template>
    </div>
  </ActivityShell>
</template>

<style scoped>
.chuanshu-page {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px;
  overflow: auto;
}

.chuanshu-card {
  padding: 14px 16px;
  border-radius: 16px;
  background: rgba(255, 255, 255, 0.88);
  box-shadow: 0 2px 10px rgba(120, 80, 40, 0.08);
  color: #3b2a1a;
}

.chuanshu-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
  font-size: 15px;
}

.chuanshu-card p {
  margin: 4px 0 0;
  font-size: 13px;
  line-height: 1.6;
}

.chuanshu-muted {
  color: #8a7560;
  font-size: 12px !important;
}

.chuanshu-badge {
  padding: 2px 8px;
  border-radius: 999px;
  background: #f3e7d3;
  color: #7a5a32;
  font-size: 12px;
  white-space: nowrap;
}

.chuanshu-badge.on {
  background: #e3f4e6;
  color: #2f7d3f;
}

.chuanshu-badge.off {
  background: #f1f1f1;
  color: #777;
}

.chuanshu-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  margin: 0;
  text-align: center;
}

.chuanshu-grid div {
  padding: 8px 4px;
  border-radius: 10px;
  background: #fbf4ea;
}

.chuanshu-grid dt,
.chuanshu-list dt {
  color: #8a7560;
  font-size: 12px;
}

.chuanshu-grid dd {
  margin: 2px 0 0;
  font-size: 18px;
  font-weight: 700;
}

.chuanshu-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 6px 0 0;
}

.chuanshu-list div {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  font-size: 13px;
}

.chuanshu-list dd {
  margin: 0;
  text-align: right;
}
</style>
