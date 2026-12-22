import type { Locale } from './locale.ts';

const summary: Record<Locale, (failed: string, skipped: string) => string> = {
  'zh-CN': (failed, skipped) => `${failed} 个节点失败，跳过 ${skipped} 个依赖节点。请重试 `,
  'en-US': (failed, skipped) =>
    `${failed} ${failed === '1' ? 'node' : 'nodes'} failed. ${skipped} dependent ${skipped === '1' ? 'node' : 'nodes'} skipped. Retry `,
  'ja-JP': (failed, skipped) => `${failed} 個のノードが失敗し、依存する ${skipped} 個のノードをスキップしました。再試行してください：`,
  'ko-KR': (failed, skipped) => `노드 ${failed}개가 실패하여 종속 노드 ${skipped}개를 건너뛰었습니다. 다시 시도하세요: `,
};

// Persisted workflow failures have a server-generated prefix followed by a user-defined node label.
export function localizeWorkflowSummary(message: string, locale: Locale) {
  return message.replace(/^(\d+) 个节点失败，跳过 (\d+) 个依赖节点。请重试 /,
    (_, failed, skipped) => summary[locale](failed, skipped));
}

export const failureGuide = {
  'zh-CN': {
    network: '网络异常或超时 · 检查网络连接', policy: '内容审核未通过 · 换图或修改提示词',
    balance: '余额不足 · 请充值', input: '缺少输入 · 补全素材或提示词',
    order: '订单待核对 · 可能已扣费，请先查看原订单', skipped: '上游失败，已跳过 · 先处理上游节点',
    other: '其他错误 · 查看节点错误详情', locate: '定位到节点', close: '关闭提示',
    batch: (n: number) => `重新运行会重新生成全部 ${n} 条并重新计费，已成功的不抵扣。`,
  },
  'en-US': {
    network: 'Network error or timeout · Check your connection', policy: 'Content blocked · Replace the image or edit the prompt',
    balance: 'Insufficient balance · Top up', input: 'Missing input · Add media or a prompt',
    order: 'Possible charge · Check the original order first', skipped: 'Skipped · Fix the failed upstream node first',
    other: 'Other error · Check the node for details', locate: 'Locate node', close: 'Dismiss',
    batch: (n: number) => `Running again regenerates and charges for all ${n} items. Successful items are not credited.`,
  },
  'ja-JP': {
    network: '通信エラーまたはタイムアウト · 接続を確認', policy: '審査で拒否 · 画像を変更するかプロンプトを修正',
    balance: '残高不足 · チャージしてください', input: '入力不足 · 素材またはプロンプトを追加',
    order: '課金の可能性あり · 元の注文を先に確認', skipped: 'スキップ · 先に上流ノードのエラーを解決',
    other: 'その他のエラー · ノードで詳細を確認', locate: 'ノードを表示', close: '閉じる',
    batch: (n: number) => `再実行すると全${n}件が再生成され、全件分が再度課金されます。成功済みの分も差し引かれません。`,
  },
  'ko-KR': {
    network: '네트워크 오류 또는 시간 초과 · 연결 확인', policy: '콘텐츠 심사 거부 · 이미지 교체 또는 프롬프트 수정',
    balance: '잔액 부족 · 충전하세요', input: '입력 누락 · 미디어 또는 프롬프트 추가',
    order: '결제 가능성 있음 · 기존 주문 먼저 확인', skipped: '건너뜀 · 상위 노드 오류 먼저 해결',
    other: '기타 오류 · 노드에서 세부 정보 확인', locate: '노드로 이동', close: '닫기',
    batch: (n: number) => `다시 실행하면 ${n}개 모두 다시 생성되고 전체 비용이 다시 청구됩니다. 이미 성공한 항목도 차감되지 않습니다.`,
  },
};
