// author: kodeholic (powered by Claude)
// SDK:RULE-FLR-ROOM-SWITCH — 차례 대기에서 옮기기 · 토글로 누르는 방 넷 1층(표는 test/_press · context 202701/20270101c).
import { table, waiting, MANY } from './_press.js'

waiting()
table('토글 · 서버가 섞인 방 넷', ['r2', 'r3'], MANY, true)
