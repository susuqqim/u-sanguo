import { Layers } from 'lucide-react';
import { TABLE_SKIN_META, useTableSkin } from '../lib/tableSkin';
import { playSoundFx } from '../lib/soundFx';

export interface TableSkinToggleProps {
  className?: string;
}

/**
 * Compact wooden tabletop switcher toggling between the two physical surfaces:
 * - `linen` (default): 实木桌沿 + 浅米亚麻桌布 + 明亮自然光
 * - `wood`: 整张胡桃实木桌 + 暖黄顶灯
 */
export function TableSkinToggle({ className = '' }: TableSkinToggleProps) {
  const skin = useTableSkin((s) => s.skin);
  const toggleSkin = useTableSkin((s) => s.toggleSkin);
  const meta = TABLE_SKIN_META[skin];
  const nextLabel = skin === 'linen' ? TABLE_SKIN_META.wood.shortLabel : TABLE_SKIN_META.linen.shortLabel;

  return (
    <button
      type="button"
      onClick={() => {
        playSoundFx('chip');
        toggleSkin();
      }}
      title={`当前：${meta.label}（点击切换为${nextLabel}）`}
      aria-label={`切换桌面材质，当前为${meta.label}`}
      className={`u3k-plaque inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition hover:brightness-105 active:scale-[0.98] cursor-pointer ${className}`}
    >
      <span
        aria-hidden="true"
        className="h-3 w-3 shrink-0 rounded-full border"
        style={
          skin === 'linen'
            ? {
                background: 'radial-gradient(circle at 35% 35%, #faf4e8, #d8c7a9)',
                borderColor: '#8d6238',
              }
            : {
                background: 'radial-gradient(circle at 35% 35%, #8a5632, #381e0e)',
                borderColor: '#dfb478',
              }
        }
      />
      <Layers className="h-3.5 w-3.5 opacity-75" aria-hidden="true" />
      <span>{meta.shortLabel}</span>
    </button>
  );
}

export default TableSkinToggle;
