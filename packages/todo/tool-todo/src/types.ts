/**
 * todo 领域的纯类型：整个列表的快照语义，以及它在会话日志里的事件。
 *
 * @module mini-dsh/todo/tool-todo/types
 */

/** agent 待办列表里的一条。 */
export interface TodoItem {
  /** 这件任务是什么：一行简短的祈使句。 */
  content: string
  /** 生命周期状态；`in_progress` 表示正在做。 */
  status: 'pending' | 'in_progress' | 'completed'
}
