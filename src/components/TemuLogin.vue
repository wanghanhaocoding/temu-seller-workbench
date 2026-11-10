<template>
  <span class="temu-login">
    <a-button
      v-if="!hideButton"
      :size="size"
      :type="type"
      :ghost="ghost"
      :loading="login.running"
      @click="start"
    >
      {{ login.running ? '登录中…' : label }}
    </a-button>

    <!-- 登录进度：右下角浮窗，不遮罩、不阻断，登录期间照样能操作页面。
         从 src/App.vue 抽出来（原来挂在顶栏）—— 登录是「账号」维度的事，
         它跟着账号管理页走；抽成组件后行操作也能复用同一个实例，不复制两份。 -->
    <div v-if="open" class="login-float">
      <div class="lf-head">
        <span class="lf-title">
          <a-spin v-if="login.running" size="small" />
          {{ loginTitle }}
        </span>
        <a-space size="small">
          <a @click="expanded = !expanded">{{ expanded ? '收起' : '详情' }}</a>
          <a @click="open = false">关闭</a>
        </a-space>
      </div>
      <div class="lf-summary">{{ lastLogLine }}</div>
      <pre v-if="expanded" class="login-log">{{ login.log.join('\n') || '启动中…' }}</pre>
      <div v-if="login.exitCode === 2" class="login-tip">
        请在刚弹出的浏览器窗口里完成短信/滑块验证，然后重新点「登录 Temu」。
      </div>
      <div v-if="login.exitCode && login.exitCode !== 0" class="lf-actions">
        <a-space>
          <a-button size="small" type="primary" @click="start">重试登录</a-button>
          <a-button size="small" @click="open = false">关闭</a-button>
        </a-space>
      </div>
    </div>
  </span>
</template>

<script setup>
import { computed, onBeforeUnmount, ref } from 'vue';
import { message } from 'ant-design-vue';
import { fetchLoginStatus, refreshSession, startLogin } from '@/api/temu';

const props = defineProps({
  size: { type: String, default: 'small' },
  type: { type: String, default: 'primary' },
  ghost: { type: Boolean, default: true },
  label: { type: String, default: '登录 Temu' },
  /**
   * 只当“进度浮窗 + 编程式入口”用，不渲染按钮。
   * 场景：登录在竞品里是**行操作**（工具栏没有登录按钮），但我们仍需要那个浮窗与
   * `start()` 给行操作复用 —— 不然 session 过期后就没有任何登录入口了。
   */
  hideButton: { type: Boolean, default: false },
});

const emit = defineEmits(['logged-in', 'failed']);

const open = ref(false);
const expanded = ref(false);
const login = ref({ running: false, exitCode: null, log: [] });

let pollTimer = null;
let hideTimer = null;

const lastLogLine = computed(() => {
  const logs = login.value.log ?? [];
  return logs.length ? logs[logs.length - 1] : '启动中…';
});

const loginTitle = computed(() => {
  if (login.value.running) return 'Temu 登录中…';
  if (login.value.exitCode === 0) return 'Temu 登录成功';
  if (login.value.exitCode === 2) return '需要人工完成验证';
  if (login.value.exitCode === null) return 'Temu 登录';
  return 'Temu 登录失败';
});

/**
 * 由父级提供一个「启动登录」的函数（返回 `{started, reason}`），组件负责浮窗与轮询。
 *
 * 为什么不让组件自己调具体接口：TemuLogin 只该管“按钮 + 进度浮窗 + 轮询”，
 * 至于“用当前店铺登录”还是“用某个账号的账密登录”，那是调用方的事（不重复两份 UI）。
 */
async function startWith(starter) {
  open.value = true;
  try {
    const r = await starter();
    if (!r || r.started === false) {
      message.warning(r?.reason ?? '未能启动登录');
      open.value = false;
      return false;
    }
  } catch (e) {
    message.error(e.message);
    open.value = false;
    return false;
  }
  login.value = { running: true, exitCode: null, log: ['已启动登录窗口…'] };
  clearTimeout(pollTimer);
  poll();
  return true;
}

async function start() {
  open.value = true;
  try {
    const r = await startLogin();
    if (!r.started) message.info(r.reason ?? '登录正在进行中');
  } catch (e) {
    message.error(e.message);
    return;
  }
  login.value = { running: true, exitCode: null, log: ['已启动登录窗口…'] };
  clearTimeout(pollTimer);
  poll();
}

function poll() {
  pollTimer = setTimeout(async () => {
    let st;
    try {
      st = await fetchLoginStatus();
    } catch (e) {
      login.value = { ...login.value, running: false, log: [...login.value.log, `读取进度失败: ${e.message}`] };
      return;
    }
    login.value = st;
    if (st.running) return poll();

    if (st.exitCode === 0) {
      try {
        // 刷新后的会话由父级去取（它才知道自己该刷什么），这里只负责通知
        const s = await refreshSession();
        message.success(`登录成功：${s?.malls?.[0]?.mallName ?? '已刷新会话'}`);
        emit('logged-in', s);
        clearTimeout(hideTimer);
        hideTimer = setTimeout(() => { open.value = false; }, 6000);
      } catch (e) {
        message.error(`登录态刷新失败：${e.message}`);
        emit('failed', e);
      }
    } else if (st.exitCode === 2) {
      message.warning('需要在浏览器窗口里完成验证，完成后重新点「登录 Temu」');
    } else {
      message.error('登录失败，请看窗口里的日志');
      emit('failed', st);
    }
  }, 1500);
}

onBeforeUnmount(() => { clearTimeout(pollTimer); clearTimeout(hideTimer); });

// 供父级复用同一个实例：`start()` = 登录当前店铺；`startWith(fn)` = 由父级指定怎么启动
// （账号页行操作走的就是后者 —— 用该行的账号密码）。
defineExpose({ start, startWith });
</script>

<style scoped>
.login-float {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 1000;
  width: 420px;
  max-width: calc(100vw - 32px);
  padding: 10px 12px;
  background: #fff;
  border: 1px solid #e8e8e8;
  border-radius: 8px;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.12);
  font-size: 12px;
}
.lf-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.lf-title {
  font-weight: 600;
}
.lf-summary {
  margin-top: 6px;
  color: #595959;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.login-log {
  margin: 8px 0 0;
  padding: 8px;
  max-height: 220px;
  overflow: auto;
  background: #fafafa;
  border-radius: 6px;
  font-size: 11px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-all;
}
.login-tip {
  margin-top: 8px;
  color: #d46b08;
}
.lf-actions {
  margin-top: 8px;
}
</style>
