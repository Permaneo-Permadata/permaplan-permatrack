import React, { useEffect, useState } from 'react';
import { getAvatarColor } from '../utils/format';

interface UserAvatarProps {
  name?: string;
  initials: string;
  avatarUrl?: string;
  size?: number;
  fontSize?: number;
  style?: React.CSSProperties;
}

export const UserAvatar: React.FC<UserAvatarProps> = ({
  name,
  initials,
  avatarUrl,
  size = 24,
  fontSize,
  style,
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [avatarUrl]);

  const cleanUrl = (avatarUrl || '').trim();
  const showImage = Boolean(cleanUrl) && !imgFailed;
  const computedFontSize = fontSize ?? Math.max(8, Math.round(size * 0.4));

  return (
    <span
      className="pm-avatar"
      style={{
        width: size,
        height: size,
        fontSize: computedFontSize,
        background: showImage ? 'transparent' : getAvatarColor(initials),
        overflow: 'hidden',
        flexShrink: 0,
        ...style,
      }}
      title={name}
    >
      {showImage ? (
        <img
          src={cleanUrl}
          alt={name || initials}
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            display: 'block',
            borderRadius: '999px',
          }}
        />
      ) : (
        initials
      )}
    </span>
  );
};
