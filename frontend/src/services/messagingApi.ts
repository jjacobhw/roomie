// The only messaging module the screens and hooks should import from.
// It picks the real backend when EXPO_PUBLIC_API_URL is set (see config.ts) and
// falls back to the in-memory mock otherwise.
import { USING_MOCK } from '../config.ts';
import * as http from './httpApi.ts';
import * as mock from './mockApi.ts';

// Both implementations must have the same functions; this line makes TypeScript check it.
const api: typeof mock = USING_MOCK ? mock : http;

export const signUp = api.signUp;
export const signIn = api.signIn;
export const signInWithGoogle = api.signInWithGoogle;
export const signOut = api.signOut;
export const registerPushToken = api.registerPushToken;
export const unregisterPushToken = api.unregisterPushToken;
export const getMyConversation = api.getMyConversation;
export const createConversation = api.createConversation;
export const joinConversation = api.joinConversation;
export const getMessages = api.getMessages;
export const sendMessage = api.sendMessage;
export const markAlertSeen = api.markAlertSeen;
export const uploadAttachment = api.uploadAttachment;
export const getChoreLists = api.getChoreLists;
export const createChoreList = api.createChoreList;
export const deleteChoreList = api.deleteChoreList;
export const createChoreItem = api.createChoreItem;
export const setChoreItemDone = api.setChoreItemDone;
export const deleteChoreItem = api.deleteChoreItem;
export const getMembers = api.getMembers;
export const renameConversation = api.renameConversation;
export const leaveConversation = api.leaveConversation;
export const removeMember = api.removeMember;
export const changeUsername = api.changeUsername;
export const renameUsername = api.renameUsername;
export const getExpenses = api.getExpenses;
export const createExpense = api.createExpense;
export const deleteExpense = api.deleteExpense;
export const setExpenseSharePaid = api.setExpenseSharePaid;
