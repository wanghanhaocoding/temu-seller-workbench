/**
 * 「只认最后一次请求」的序号守卫 —— 前端竞态处理的最小机制（零依赖、可单独测试）
 *
 * 为什么要有它：本仓多处是「await 回来后无条件写 items/total/loading」，而并发触发点很多
 * （切页签 / 翻页 / 改筛选 / 点刷新 / 改 tab）。**后 resolve 的那个与「最后一次用户操作」无关**，
 * 现象是「页签显示 A、表格内容是 B」，而且先完成者会把 loading 提前解除。
 * `views/pod/sensenova.vue` 早就用 `gallerySeq / refSeq` 自己实现了这套（那里的注释就写着
 * 「期间又刷新了一次，这批作废」）—— 那是正例，本文件把它抽成共享件，避免逐处再手写一遍。
 *
 * 用法：
 *   const guard = createLatestGuard();
 *   async function load() {
 *     const seq = guard.begin();          // 每次发起都拿一个新序号
 *     loading.value = true;
 *     try {
 *       const r = await fetchX();
 *       if (!guard.isLatest(seq)) return; // 期间又发了新请求 → 这批作废，**不写任何状态**
 *       items.value = r.items;
 *     } finally {
 *       if (guard.isLatest(seq)) loading.value = false; // 只有最新那次能解除 loading
 *     }
 *   }
 *
 * 注意：`isLatest` 判的是「有没有更晚的 begin」而不是「这次是否成功」—— 所以失败分支里
 * 也要判一次，否则一个旧的失败会把新请求的 loading 提前关掉。
 */
export function createLatestGuard() {
  let n = 0;
  return {
    /** 开始一次请求，返回本次的序号 */
    begin: () => ++n,
    /** 这个序号还是最新的吗（最新 = 没被更晚的 begin 顶掉） */
    isLatest: (seq) => seq === n,
  };
}
