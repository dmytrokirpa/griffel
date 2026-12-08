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

export const useButtonStyles_unstable = (state: {
  appearance: 'primary' | undefined;
  size: 'small' | 'large';
  disabled: boolean;
  root: { className?: string };
}) => {
  const rootBaseClassName = useRootBaseClassName();
  const rootStyles = useRootStyles();

  state.root.className = mergeClasses(
    'fui-Button',
    rootBaseClassName,
    state.appearance && rootStyles[state.appearance],
    rootStyles[state.size],
    state.disabled && rootStyles.disabled,
    state.root.className,
  );
};
