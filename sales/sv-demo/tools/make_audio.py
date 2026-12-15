#!/usr/bin/env python3
"""sv-demo 고정 멘트 7종 MP3 생성기 — 한국어 여성 음성(ko-KR-SunHiNeural).

2026-12-15: Google 번역 TTS(tl=ko, 남성)로 만들었던 고정 멘트가 남자 목소리라
여성 목소리로 다시 만들면서 추가한 스크립트입니다. 문구를 고칠 때는 아래 TEXTS 를
index.html 의 PRESETS / SIM_TEXT 와 똑같이 맞춘 뒤 이 스크립트를 다시 돌리세요.

준비:
    pip install edge-tts            # 무료, 키 불필요
    (ffmpeg 필요)

실행:
    python3 sales/sv-demo/tools/make_audio.py

하는 일:
    ① edge-tts 로 문장 전체를 한 번에 합성 (rate -10% = 안내방송 톤)
    ② 문장 사이 1초 안팎의 빈 곳을 0.3초로 줄이고 앞뒤 무음을 다듬음
    ③ loudnorm 으로 7종 음량을 -18 LUFS 로 통일 (3W 스피커에서 크기 들쭉날쭉 방지)
    ④ 24kHz · 모노 · 64kbps MP3 로 sales/sv-demo/audio/ 에 저장 (원본과 같은 규격)
"""

import asyncio
import os
import subprocess
import tempfile

import edge_tts

VOICE = 'ko-KR-SunHiNeural'   # Microsoft 한국어 여성 음성 (edge-tts, 무료)
RATE = '-10%'                 # 안내방송용으로 조금 천천히

TEXTS = {
    'guide_up': '안녕하세요. 지금부터 등산로 안전 안내를 시작합니다. 이 구간은 급경사와 낙석 위험 구역입니다. 서로 간격을 유지하시고 난간을 잡고 천천히 이동해 주세요. 안전한 산행 되시길 바랍니다.',
    'notice_rain': '지금 우천으로 노면이 젖어 있습니다. 바위와 나무뿌리 구간에서는 미끄럼에 각별히 주의하시고, 등산화의 접지력을 확인해 주세요. 강풍이 불 때는 잠시 쉬어 가시기 바랍니다.',
    'disaster_2': '이 지역은 산불 조심 구역입니다. 인화물질 반입과 흡연, 취사는 금지되어 있습니다. 연기나 불꽃을 발견하시면 즉시 119 또는 관리사무소에 신고해 주세요.',
    'guide_down': '해가 지고 있습니다. 오늘 일몰은 오후 다섯 시 십 분입니다. 안전한 하산을 위해 우측 하산로를 이용하시고, 손전등을 준비해 주세요. 하산 중 실족에 주의하십시오.',
    'notice_sos': '비상 호출이 접수되었습니다. 현재 위치는 삼부골 갈림길 상단입니다. 구조 요청을 확인했으며, 관리사무소와 119에 동시 통보했습니다. 안전한 장소에서 구조대를 기다려 주십시오.',
    'sim_up': '안녕하세요. 등산로 입구 안내입니다. 지금 입산하시는 구간은 급경사와 낙석 위험 구역입니다. 서로 간격을 유지하시고 난간을 잡고 천천히 이동해 주세요. 산불 예방을 위해 인화물질 반입과 흡연, 취사는 금지되어 있습니다. 안전한 산행 되시길 바랍니다.',
    'sim_down': '수고하셨습니다. 지금 하산하시는 구간입니다. 노면이 미끄러울 수 있으니 바위와 나무뿌리 구간에서는 발밑을 잘 살피고 천천히 내려오세요. 해가 지기 전에 하산을 마치시고, 어두워질 것에 대비해 손전등을 준비해 주세요. 안전하게 귀가하시길 바랍니다.',
}

FILTER = (
    'silenceremove=start_periods=1:start_duration=0.05:start_threshold=-45dB,'
    'areverse,'
    'silenceremove=start_periods=1:start_duration=0.05:start_threshold=-45dB,'
    'areverse,'
    'silenceremove=stop_periods=-1:stop_duration=0.32:stop_threshold=-45dB,'
    'loudnorm=I=-18:TP=-2:LRA=11'
)

HERE = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.normpath(os.path.join(HERE, '..', 'audio'))


async def synth_all(tmp_dir):
    for key, text in TEXTS.items():
        await edge_tts.Communicate(text, VOICE, rate=RATE).save(os.path.join(tmp_dir, key + '.mp3'))


def encode(src, dst):
    subprocess.run([
        'ffmpeg', '-hide_banner', '-loglevel', 'error', '-y',
        '-i', src,
        '-af', FILTER,
        '-c:a', 'libmp3lame', '-b:a', '64k', '-ar', '24000', '-ac', '1',
        '-metadata', 'artist=IPROTEK',
        '-metadata', 'comment=' + VOICE + ' (edge-tts)',
        '-metadata', 'title=sv-demo ' + os.path.basename(dst)[:-4],
        dst,
    ], check=True)


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        asyncio.run(synth_all(tmp))
        for key in TEXTS:
            encode(os.path.join(tmp, key + '.mp3'), os.path.join(OUT_DIR, key + '.mp3'))
            print('wrote', os.path.join(OUT_DIR, key + '.mp3'))


if __name__ == '__main__':
    main()
