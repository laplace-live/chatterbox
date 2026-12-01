import type { LiveMessageMap } from '../lib/live-messages'

type SuperChatMessage = LiveMessageMap['SUPER_CHAT_MESSAGE']

/** A complete `SUPER_CHAT_MESSAGE` as the danmaku socket sends it at `sendTime` (epoch ms); `data` overrides the defaults. */
export function superChatMessage(
  data: Partial<SuperChatMessage['data']> & Pick<SuperChatMessage['data'], 'id'>,
  { roomid = 1001, sendTime = 1_795_880_000_000 }: { roomid?: number; sendTime?: number } = {}
): SuperChatMessage {
  const ts = Math.floor(sendTime / 1000)
  const uid = data.uid ?? 42
  return {
    cmd: 'SUPER_CHAT_MESSAGE',
    roomid,
    is_report: true,
    msg_id: `${data.id}:1000:1000`,
    p_is_ack: true,
    p_msg_type: 1,
    send_time: sendTime,
    data: {
      background_bottom_color: '#2A60B2',
      background_color: '#EDF5FF',
      background_color_end: '#405D85',
      background_color_start: '#3171BC',
      background_icon: '',
      background_image: '',
      background_price_color: '#7497CD',
      color_point: 0.7,
      end_time: ts + 60,
      gift: { gift_id: 12000, gift_name: '醒目留言', num: 1 },
      group_medal: { is_lighted: 0, medal_id: 0, name: '' },
      is_mystery: false,
      is_ranked: 0,
      is_send_audit: 0,
      medal_info: null,
      message: '',
      message_font_color: '#A3F6FF',
      message_trans: '',
      price: 30,
      rate: 1000,
      start_time: ts,
      time: 60,
      token: 'C3A1E1B8',
      trans_mark: 0,
      ts,
      uid,
      uinfo: {
        uid,
        base: {
          name: '观众',
          face: '',
          name_color: 0,
          is_mystery: false,
          risk_ctrl_info: null,
          origin_info: null,
          official_info: { role: 0, title: '', desc: '', type: -1 },
          name_color_str: '',
        },
        medal: null,
        wealth: null,
        title: null,
      },
      user_info: {
        face: '',
        face_frame: '',
        guard_level: 0,
        is_main_vip: 0,
        is_svip: 0,
        is_vip: 0,
        level_color: '#969696',
        manager: 0,
        name_color: '#666666',
        title: '',
        uname: '观众',
        user_level: 1,
      },
      ...data,
    },
  }
}
