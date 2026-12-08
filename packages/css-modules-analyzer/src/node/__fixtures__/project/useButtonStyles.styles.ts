import { makeStyles, makeResetStyles, mergeClasses } from '@griffel/react';

const useRootBaseClassName = makeResetStyles({
  backgroundColor: 'white',
  color: 'black',
});

const useRootStyles = makeStyles({
  primary: {
    backgroundColor: 'blue',
    ':hover': { backgroundColor: 'darkblue' },
  },
  small: { padding: '2px' },
  large: { padding: '8px' },
  disabled: {
    backgroundColor: 'grey',
    '@media (forced-colors: active)': { backgroundColor: 'GrayText' },
  },
});

const useIconStyles = makeStyles({
  base: { color: 'red', ':hover': { color: 'blue' } },
});

export const useButtonStyles_unstable = (state: {
  appearance: 'primary' | undefined;
  size: 'small' | 'large';
  disabled: boolean;
  root: { className?: string };
  icon?: { className?: string };
}) => {
  const rootBaseClassName = useRootBaseClassName();
  const rootStyles = useRootStyles();
  const iconStyles = useIconStyles();

  state.root.className = mergeClasses(
    'fui-Button',
    rootBaseClassName,
    state.appearance && rootStyles[state.appearance],
    rootStyles[state.size],
    state.disabled && rootStyles.disabled,
    state.root.className,
  );

  if (state.icon) {
    state.icon.className = mergeClasses(iconStyles.base, state.icon.className);
  }
};
