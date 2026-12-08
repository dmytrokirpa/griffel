import * as React from 'react';
import { makeStyles, mergeClasses } from '@griffel/react';
import { Button } from './Button';

const useStyles = makeStyles({
  button: { backgroundColor: 'transparent', paddingTop: '0' },
  selected: { backgroundColor: 'yellow' },
  icon: { color: 'green' },
});

export const Toolbar = (props: { selected: boolean }) => {
  const styles = useStyles();

  return (
    <Button
      className={mergeClasses(styles.button, props.selected && styles.selected)}
      icon={{ className: styles.icon }}
    />
  );
};
