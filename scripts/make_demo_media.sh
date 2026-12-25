#!/usr/bin/env bash
# Rebuilds the bundled demo videos and music from stock images. Requires ffmpeg on PATH.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p assets/demo

scene() { # image, output, duration, direction
  local img="$1" out="$2" dur="$3" dir="${4:-in}"
  local frames=$(( dur * 30 ))
  local zexpr="min(zoom+0.0008,1.16)"
  local xexpr="iw/2-(iw/zoom/2)"
  local yexpr="ih/2-(ih/zoom/2)"
  if [ "$dir" = "out" ]; then
    zexpr="if(eq(on,1),1.16,max(zoom-0.0008,1.0))"
  elif [ "$dir" = "pan" ]; then
    zexpr="1.12"
    xexpr="(iw-iw/zoom)*on/${frames}"
  fi
  ffmpeg -y -v error -i "$img" -vf "scale=2560:1440:force_original_aspect_ratio=increase,crop=2560:1440,zoompan=z='${zexpr}':x='${xexpr}':y='${yexpr}':d=${frames}:s=1280x720:fps=30,format=yuv420p" -frames:v "$frames" -c:v libx264 -preset veryfast -crf 23 "$out"
}

mkdir -p assets/demo/.work
scene assets/stock/mountain.jpg assets/demo/.work/a.mp4 4 in
scene assets/stock/ocean.jpg assets/demo/.work/b.mp4 4 pan
scene assets/stock/desert.jpg assets/demo/.work/c.mp4 4 out
printf "file 'a.mp4'\nfile 'b.mp4'\nfile 'c.mp4'\n" > assets/demo/.work/list.txt
ffmpeg -y -v error -f concat -safe 0 -i assets/demo/.work/list.txt -c copy assets/demo/ocean_escape.mp4

scene assets/stock/forest.jpg assets/demo/.work/d.mp4 4 pan
scene assets/stock/neon.jpg assets/demo/.work/e.mp4 4 out
printf "file 'd.mp4'\nfile 'e.mp4'\n" > assets/demo/.work/list2.txt
ffmpeg -y -v error -f concat -safe 0 -i assets/demo/.work/list2.txt -c copy assets/demo/forest_dream.mp4

# 120 BPM synth pulse (16 s, stereo 44.1 kHz AAC)
ffmpeg -y -v error -f lavfi -i "aevalsrc='0.55*exp(-30*mod(t\,0.5))*sin(2*PI*58*mod(t\,0.5))+0.13*sin(2*PI*6000*t)*exp(-150*mod(t\,0.25))+0.16*sin(2*PI*(220+110*mod(floor(t/2)\,4))*t)+0.10*sin(2*PI*329.63*t)+0.08*sin(2*PI*440*t)*exp(-8*mod(t\,0.5))':s=44100:d=16" -ac 2 -c:a aac -b:a 160k assets/demo/pulse_120.m4a

# 90 BPM mellow beat (18 s)
ffmpeg -y -v error -f lavfi -i "aevalsrc='0.50*exp(-26*mod(t\,0.6666667))*sin(2*PI*52*mod(t\,0.6666667))+0.10*sin(2*PI*4200*t)*exp(-120*mod(t\,0.3333333))+0.13*sin(2*PI*(174.61+30*mod(floor(t/2.6666667)\,3))*t)+0.09*sin(2*PI*261.63*t)+0.07*sin(2*PI*392*t)*(0.6+0.4*sin(2*PI*0.3*t))':s=44100:d=18" -ac 2 -c:a aac -b:a 160k assets/demo/night_drive.m4a

ls -lh assets/demo
ffprobe -v error -show_entries format=duration:stream=codec_type,width,height -of compact assets/demo/ocean_escape.mp4
