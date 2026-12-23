# A throwaway keyring for the service's keys, as on a computer without a screen.
printf 'verify' | gnome-keyring-daemon --unlock --components=secrets > /tmp/keyring.env; export $(cat /tmp/keyring.env)
python -u verify317/run.py
