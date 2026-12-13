/**
 * 资源清单、图片加载与音频播放
 *
 * 离线包约束：不能用 fetch / XMLHttpRequest，所以图片用 <img> 加载，音频用 <audio> 播放，
 * 全部走相对路径。清单写死在代码里，加载失败只跳过，渲染时走色块兜底。
 */

import { CARD_CONFIG, NEUTRAL_CARDS } from '../../assets/scripts/config/card-config';
import type { BuildingItemId, FactionId, UnitType } from '../../assets/scripts/core/types';

/** 美术根目录（相对 index.html） */
export const ART_DIR = './assets/art/';
/** 音频根目录（相对 index.html） */
export const AUDIO_DIR = './assets/audio/';

const FACTIONS: FactionId[] = ['fruit', 'wood', 'animal'];
const ROLES: UnitType[] = ['tank', 'ranged', 'aoe', 'rush', 'siege'];

/** 美术文件路径（相对 ART_DIR） */
export const ART = {
    unit: (faction: FactionId, role: UnitType) => `units/u_${faction}_${role}.png`,
    hq: (faction: FactionId) => `units/hq_${faction}.png`,
    factory: (role: UnitType) => `buildings/b_factory_${role}.png`,
    academy: 'buildings/b_academy.png',
    aura: 'buildings/b_aura.png',
    tower: 'buildings/b_tower.png',
    map: 'map/map_bg.jpg',
    /** 阵营卡带阵营前缀，中立卡用 neutral */
    card: (faction: FactionId | null, id: string) => `cards/card_${faction ?? 'neutral'}_${id}.png`,
    fx: {
        arrow: 'fx/fx_arrow.png',
        bolt: 'fx/fx_bolt.png',
        boulder: 'fx/boulder_clean.png',
        boom: 'fx/fx_boom.png',
        debris: 'fx/fx_debris.png',
        glow: 'fx/fx_glow.png',
        heal: 'fx/fx_heal.png',
        ring: 'fx/fx_ring.png',
        slash: 'fx/fx_slash.png',
        smoke: 'fx/fx_smoke.png',
        star: 'fx/fx_star.png',
    },
    ui: {
        coin: 'ui/ico_coin.png',
        pop: 'ui/ico_pop.png',
        kill: 'ui/ico_kill.png',
        wave: 'ui/ico_wave.png',
        hpRed: 'ui/ico_hp_red.png',
        hpBlue: 'ui/ico_hp_blue.png',
        star: 'ui/ico_star.png',
        time: 'ui/ico_time.png',
        up: 'ui/ico_up.png',
        research: 'ui/ico_research.png',
        lock: 'ui/ico_lock.png',
        hand: 'ui/ico_hand.png',
        build: (id: BuildingItemId) => `ui/ico_build_${id}.png`,
    },
};

/** 全部需要加载的美术文件（测试用它核对磁盘文件是否齐全） */
export function allArtPaths(): string[] {
    const paths: string[] = [];
    for (const faction of FACTIONS) {
        for (const role of ROLES) paths.push(ART.unit(faction, role));
        paths.push(ART.hq(faction));
    }
    for (const role of ROLES) paths.push(ART.factory(role));
    paths.push(ART.academy, ART.aura, ART.tower, ART.map);
    for (const name of Object.values(ART.fx)) paths.push(name);
    for (const name of Object.values(ART.ui)) {
        if (typeof name === 'string') paths.push(name);
    }
    for (const id of ['tank', 'ranged', 'aoe', 'rush', 'siege', 'academy', 'aura'] as BuildingItemId[]) {
        paths.push(ART.ui.build(id));
    }
    for (const faction of FACTIONS) {
        for (const card of CARD_CONFIG[faction]) paths.push(ART.card(faction, card.id));
    }
    for (const card of NEUTRAL_CARDS) paths.push(ART.card(null, card.id));
    return paths;
}

/** 音效名 → 音频文件名 */
export type SoundName =
    | 'click' | 'build' | 'upgrade' | 'coin' | 'card' | 'attack' | 'hit'
    | 'siege' | 'crystal' | 'kill' | 'victory' | 'defeat' | 'sudden';

export const SOUND_FILES: Record<SoundName, string> = {
    click: 'ui_click.m4a',
    build: 'build.m4a',
    upgrade: 'upgrade.m4a',
    coin: 'coin.m4a',
    card: 'card_confirm.m4a',
    attack: 'attack_light.m4a',
    hit: 'hit_heavy.m4a',
    siege: 'siege_impact.m4a',
    crystal: 'crystal_hit.m4a',
    kill: 'kill.m4a',
    victory: 'victory.m4a',
    defeat: 'defeat.m4a',
    sudden: 'sudden_death.m4a',
};

/** 背景音乐名与文件：主页、战斗两首轮换、决战时刻 */
export type MusicName = 'home' | 'battleA' | 'battleB' | 'sudden';

export const MUSIC_FILES: Record<MusicName, string> = {
    home: 'home.m4a',
    battleA: 'battle_a.m4a',
    battleB: 'battle_b.m4a',
    sudden: 'sudden.m4a',
};

/** 图片资源库：按路径缓存已加载的图片 */
export class Assets {
    private images = new Map<string, HTMLImageElement>();

    /** 并行加载全部美术；单张失败不阻塞（渲染时走色块兜底） */
    loadImages(): Promise<void> {
        const paths = allArtPaths();
        return Promise.all(paths.map(path => new Promise<void>(resolve => {
            const img = new Image();
            img.addEventListener('load', () => {
                this.images.set(path, img);
                resolve();
            });
            img.addEventListener('error', () => resolve());
            img.src = ART_DIR + path;
        }))).then(() => undefined);
    }

    get(path: string): HTMLImageElement | null {
        return this.images.get(path) ?? null;
    }

    has(path: string): boolean {
        return this.images.has(path);
    }
}

/** 同一音效的最小播放间隔（毫秒）：团战时避免几十个声音叠在一起 */
const THROTTLE_MS: Partial<Record<SoundName, number>> = {
    attack: 90,
    hit: 90,
    coin: 120,
    kill: 120,
    crystal: 200,
    siege: 120,
};

/** 每个音效准备几个播放实例，允许重叠 */
const POOL_SIZE = 3;

/** 音频管理：音效节流播放、多曲目背景音乐切换、静音开关 */
export class AudioManager {
    private pools = new Map<SoundName, HTMLAudioElement[]>();
    /** 每首背景音乐一个播放实例，切换时不重复加载 */
    private musics = new Map<MusicName, HTMLAudioElement>();
    /** 当前正在播放的曲目（切同曲时跳过，避免音乐重启） */
    private current: MusicName | null = null;
    private lastPlay = new Map<SoundName, number>();
    private muted = false;

    /** 创建音频元素并开始预加载（不等待下载完成） */
    load(): void {
        for (const name of Object.keys(SOUND_FILES) as SoundName[]) {
            const pool: HTMLAudioElement[] = [];
            for (let i = 0; i < POOL_SIZE; i++) {
                const audio = new Audio();
                audio.preload = 'auto';
                audio.volume = 0.55;
                audio.src = AUDIO_DIR + SOUND_FILES[name];
                pool.push(audio);
            }
            this.pools.set(name, pool);
        }
        for (const name of Object.keys(MUSIC_FILES) as MusicName[]) {
            const audio = new Audio();
            audio.preload = 'auto';
            audio.loop = true;
            audio.volume = 0.3;
            audio.src = AUDIO_DIR + MUSIC_FILES[name];
            this.musics.set(name, audio);
        }
    }

    /** 播放一个音效（带节流；浏览器拒绝自动播放时静默忽略） */
    play(name: SoundName): void {
        const now = Date.now();
        const gap = THROTTLE_MS[name] ?? 40;
        if (now - (this.lastPlay.get(name) ?? 0) < gap) return;
        this.lastPlay.set(name, now);
        const pool = this.pools.get(name);
        if (!pool) return;
        const audio = pool.find(item => item.paused || item.ended) ?? pool[0];
        try {
            audio.currentTime = 0;
        } catch {
            // 某些浏览器在未就绪时设置进度会抛错，忽略即可
        }
        audio.muted = this.muted;
        const result = audio.play();
        if (result && typeof result.catch === 'function') result.catch(() => undefined);
    }

    /** 播放指定背景音乐（正在播同一首时不动；浏览器拒绝自动播放时静默忽略） */
    startMusic(name: MusicName): void {
        if (this.current === name) {
            // 同一首：只需确保它在播（比如刚解除静音）
            const audio = this.musics.get(name);
            if (audio && audio.paused) {
                audio.muted = this.muted;
                const result = audio.play();
                if (result && typeof result.catch === 'function') result.catch(() => undefined);
            }
            return;
        }
        if (this.current !== null) this.musics.get(this.current)?.pause();
        const audio = this.musics.get(name);
        if (!audio) return;
        this.current = name;
        audio.muted = this.muted;
        const result = audio.play();
        if (result && typeof result.catch === 'function') result.catch(() => undefined);
    }

    /** 当前是否有背景音乐在播 */
    musicPlaying(): boolean {
        return this.current !== null && !this.musics.get(this.current)!.paused;
    }

    stopMusic(): void {
        if (this.current === null) return;
        const audio = this.musics.get(this.current);
        if (audio) {
            audio.pause();
            try {
                audio.currentTime = 0;
            } catch {
                // 某些浏览器在未就绪时设置进度会抛错，忽略即可
            }
        }
        this.current = null;
    }

    setMuted(muted: boolean): void {
        this.muted = muted;
        for (const audio of this.musics.values()) audio.muted = muted;
    }

    isMuted(): boolean {
        return this.muted;
    }
}
