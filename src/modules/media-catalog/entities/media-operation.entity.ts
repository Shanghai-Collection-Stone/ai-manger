import type { ObjectId } from 'mongodb';

/** @description 素材操作记录覆盖的素材类型。 @keyword-cn 素材类型, 操作对象 @keyword-en media-kind, operation-target */
export type MediaKind = 'image' | 'video';

/** @description 操作记录的动作类型：批量编辑、移入回收站、标签合并、空标签清理。 @keyword-cn 操作类型, 批量动作 @keyword-en operation-kind, batch-action */
export type MediaOperationKind = 'edit' | 'trash' | 'tag-merge' | 'tag-cleanup';

/** @description 单个素材在操作前后的可恢复字段，只保存本次改动过的字段。 @keyword-cn 素材快照, 可撤销字段 @keyword-en media-field-state, undoable-fields */
export interface MediaFieldState {
  tags?: string[];
  note?: string;
  groupId?: string | number | null;
  favorite?: boolean;
  aiFaceProtected?: boolean;
  trashed?: boolean;
}

/** @description 一次操作涉及的单个素材快照，独立成行，不受单文档大小限制。 @keyword-cn 操作明细, 撤销快照 @keyword-en operation-item, undo-snapshot */
export interface MediaOperationItemEntity {
  _id: ObjectId;
  scopeKey: string;
  operationId: string;
  media: MediaKind;
  mediaId: number;
  before: MediaFieldState;
  after: MediaFieldState;
  expireAt: Date;
}

/** @description 标签字典随操作发生的变化，撤销时按此还原。 @keyword-cn 标签字典变更, 撤销合并 @keyword-en dictionary-change, undo-merge */
export interface MediaDictionaryChange {
  /** 从分类里移走的标签及其原位置 */
  removed: Array<{ categoryId: string; tag: string; index: number }>;
  /** 本次新放进分类的标签 */
  added: Array<{ categoryId: string; tag: string }>;
  /** 同义词表的前后变化；没动过同义词时为空 */
  aliases?: { removed: Array<{ alias: string; tag: string }>; added: Array<{ alias: string; tag: string }> };
}

/** @description 一次批量操作的记录，30 天后自动清理。 @keyword-cn 操作记录, 批量操作 @keyword-en media-operation, batch-operation */
export interface MediaOperationEntity {
  _id: ObjectId;
  id: string;
  scopeKey: string;
  userId: string;
  kind: MediaOperationKind;
  media: MediaKind | 'mixed';
  title: string;
  succeeded: number;
  failed: number;
  status: 'done' | 'undoing' | 'undone';
  dictionary?: MediaDictionaryChange;
  undoResult?: { restored: number; skipped: number };
  createdAt: Date;
  updatedAt: Date;
  undoneAt?: Date;
  expireAt: Date;
}

/** @description 返回给前端的操作记录。 @keyword-cn 操作记录视图 @keyword-en media-operation-view */
export type MediaOperationView = Omit<MediaOperationEntity, '_id' | 'scopeKey' | 'dictionary' | 'expireAt'>;
